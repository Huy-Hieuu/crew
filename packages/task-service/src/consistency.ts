// The consistency check behind Phase 1 acceptance criterion 3, and the reconciler's check from Phase 2:
// the event log, replayed, must give exactly the rows, and every unfinished task must have a live owner.
import { createHash } from 'node:crypto'
import { isTerminal } from '@crew/contracts'
import type { Event, UsageTotals } from '@crew/contracts'
import type { CrewStore, ReadTx, TaskRow } from '@crew/storage'
import { addUsage, allTasks, eventContract, RUN_FINISH_JOB, TASK_START_JOB, zeroUsage } from './shared.ts'

export type ViolationKind =
  | 'seq_gap'
  | 'task_fold'
  | 'run_fold'
  | 'model_call_unrecorded'
  | 'artifact_unrecorded'
  | 'artifact_file'
  | 'double_terminal'
  | 'no_owner'

export interface Violation {
  kind: ViolationKind
  message: string
}

export interface ConsistencyReport {
  ok: boolean
  violations: Violation[]
}

const PAGE = 1000

function checkSeq(r: ReadTx, out: Violation[]): void {
  let expected = 1
  for (;;) {
    const page = r.events.after(expected - 1, PAGE)
    for (const e of page) {
      if (e.seq !== expected) {
        out.push({ kind: 'seq_gap', message: `event seq jumps from ${expected - 1} to ${e.seq}` })
      }
      expected = e.seq + 1
    }
    if (page.length < PAGE) return
  }
}

function checkTask(task: TaskRow, events: Event[], out: Violation[]): void {
  let folded: { state: string; waiting_on: string | null; outcome: string | null } | null = null
  let terminalEvents = 0
  for (const e of events) {
    if (e.type === 'task.created') folded = e.payload.task
    if (e.type !== 'task.state_changed') continue
    folded = e.payload.task
    if (isTerminal(e.payload.task.state)) terminalEvents++
  }
  if (folded === null) {
    out.push({ kind: 'task_fold', message: `task ${task.id} has no task.created event` })
  } else if (folded.state !== task.state || folded.waiting_on !== task.waiting_on || folded.outcome !== task.outcome) {
    out.push({
      kind: 'task_fold',
      message: `task ${task.id} row is ${task.state}/${task.waiting_on}/${task.outcome}, its events give ${folded.state}/${folded.waiting_on}/${folded.outcome}`,
    })
  }
  if (terminalEvents > 1) {
    out.push({ kind: 'double_terminal', message: `task ${task.id} was made terminal by ${terminalEvents} events` })
  }
}

function checkRuns(r: ReadTx, task: TaskRow, events: Event[], out: Violation[]): void {
  for (const run of r.runs.forTask(task.id)) {
    let state: string | null = null
    let usage: UsageTotals = zeroUsage()
    for (const e of events) {
      if (e.run_id !== run.id) continue
      if (e.type === 'run.usage') usage = addUsage(usage, e.payload.delta)
      if ('run' in e.payload) state = e.payload.run.state
    }
    if (state !== run.state) {
      out.push({ kind: 'run_fold', message: `run ${run.id} row is ${run.state}, its events give ${String(state)}` })
    }
    if (JSON.stringify(usage) !== JSON.stringify(run.usage)) {
      out.push({ kind: 'run_fold', message: `run ${run.id} usage differs from the sum of its run.usage events` })
    }
    const returned = new Set<string>()
    for (const e of events)
      if (e.type === 'run.model_returned' && e.run_id === run.id) returned.add(e.payload.request_id)
    for (const call of r.modelCalls.forRun(run.id)) {
      if (!returned.has(call.id)) {
        out.push({ kind: 'model_call_unrecorded', message: `model call ${call.id} has no run.model_returned event` })
      }
    }
  }
}

function checkArtifacts(store: CrewStore, r: ReadTx, task: TaskRow, events: Event[], out: Violation[]): void {
  const recorded = new Set<string>()
  for (const e of events) if (e.type === 'artifact.stored') recorded.add(e.payload.artifact.id)
  for (const a of r.artifacts.forTask(task.id)) {
    if (!recorded.has(a.id)) {
      out.push({ kind: 'artifact_unrecorded', message: `artifact ${a.id} has no artifact.stored event` })
    }
    let hash: string
    try {
      hash = createHash('sha256').update(store.artifacts.get(a.storage_ref)).digest('hex')
    } catch {
      out.push({ kind: 'artifact_file', message: `artifact ${a.id} has no readable file at ${a.storage_ref}` })
      continue
    }
    if (hash !== a.sha256) {
      out.push({ kind: 'artifact_file', message: `artifact ${a.id} file hash does not match its row` })
    }
  }
}

export function checkConsistency(store: CrewStore): ConsistencyReport {
  const violations: Violation[] = []
  store.read((r) => {
    checkSeq(r, violations)
    const startJobs = new Set<string>()
    let pendingFinishJobs = 0
    for (const job of r.jobs.list()) {
      if (job.failed_at !== null) continue
      if (job.kind === RUN_FINISH_JOB) pendingFinishJobs++
      if (job.kind !== TASK_START_JOB) continue
      const payload = job.payload
      if (
        typeof payload === 'object' &&
        payload !== null &&
        'task_id' in payload &&
        typeof payload.task_id === 'string'
      ) {
        startJobs.add(payload.task_id)
      }
    }
    const tasks = allTasks(r)
    const liveRuns = tasks.reduce(
      (n, task) => n + r.runs.forTask(task.id).filter((run) => run.state !== 'ended').length,
      0,
    )
    // A queued task waiting for a free slot is owned by the live runs that fill the cap:
    // the run.finish job of each one starts the oldest queued task.
    const cap = r.crews.get(store.crewId)?.concurrency_cap ?? Infinity
    const waitingForSlot = liveRuns >= cap || pendingFinishJobs > 0
    for (const task of tasks) {
      const events = r.events.forTask(task.id).map(eventContract)
      checkTask(task, events, violations)
      checkRuns(r, task, events, violations)
      checkArtifacts(store, r, task, events, violations)
      if (isTerminal(task.state)) continue
      const liveRun = r.runs.forTask(task.id).some((run) => run.state !== 'ended')
      if (task.state === 'queued' && waitingForSlot) continue
      if (!liveRun && !startJobs.has(task.id)) {
        violations.push({
          kind: 'no_owner',
          message: `task ${task.id} is ${task.state} with no task.start job and no live run`,
        })
      }
    }
  })
  return { ok: violations.length === 0, violations }
}
