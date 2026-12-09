// Runs: creation with a fresh incarnation, sandbox assignment, server-side ends and the Agent Runner's run event report.
import { randomBytes } from 'node:crypto'
import { isTerminal, validateRunEventReport } from '@crew/contracts'
import type { ErrorClass, RunEvent, RunEventReport } from '@crew/contracts'
import type { EventRow, RunRow, TaskRow, Tx } from '@crew/storage'
import {
  addUsage,
  appendEvent,
  applyTransition,
  eventContract,
  JOB_MAX_ATTEMPTS,
  requireRun,
  requireTask,
  RUN_FINISH_JOB,
  runContract,
  TaskServiceError,
  zeroUsage,
} from './shared.ts'
import type { Actor, Ctx } from './shared.ts'

export type ReportResult =
  | { status: 'accepted'; accepted: number; duplicates: number }
  | { status: 'stale_incarnation' }
  | { status: 'run_ended' }

const supervisor: Actor = { kind: 'supervisor', ref: null }

export function createRun(ctx: Ctx, taskId: string, backend: string) {
  return ctx.store.transact((tx) => {
    const task = requireTask(tx, taskId)
    if (isTerminal(task.state)) {
      throw new TaskServiceError('conflict', `task service: task ${taskId} is ${task.state} and gets no new run`)
    }
    const runs = tx.runs.forTask(taskId)
    const live = runs.find((r) => r.state !== 'ended')
    if (live !== undefined) {
      throw new TaskServiceError('conflict', `task service: task ${taskId} still has run ${live.id}`)
    }
    const at = ctx.now()
    const row: RunRow = {
      id: ctx.newId('run'),
      crew_id: ctx.crewId,
      task_id: taskId,
      attempt: runs.length + 1,
      incarnation: `inc_${randomBytes(16).toString('hex')}`,
      backend,
      session_ref: null,
      sandbox_ref: null,
      workspace_ref: null,
      state: 'starting',
      // Liveness starts at creation, so a run that never reports is seen as stalled.
      last_heartbeat_at: at,
      usage: zeroUsage(),
      error_class: null,
      created_at: at,
      ended_at: null,
    }
    appendEvent(tx, ctx, at, {
      type: 'run.created',
      task_id: taskId,
      run_id: row.id,
      actor: supervisor,
      payload: { run: runContract(row) },
      trace_id: task.trace_id,
      idempotency_key: `run.created:${row.id}`,
    })
    tx.runs.insert(row)
    return runContract(row)
  })
}

export function setRunSandbox(ctx: Ctx, runId: string, sandboxRef: string): void {
  ctx.store.transact((tx) => {
    const run = requireRun(tx, runId)
    if (run.sandbox_ref === sandboxRef) return
    if (run.state === 'ended') throw new TaskServiceError('conflict', `task service: run ${runId} has ended`)
    const next: RunRow = { ...run, sandbox_ref: sandboxRef }
    appendEvent(tx, ctx, ctx.now(), {
      type: 'run.sandbox_assigned',
      task_id: run.task_id,
      run_id: runId,
      actor: supervisor,
      payload: { run: runContract(next) },
      trace_id: requireTask(tx, run.task_id).trace_id,
      idempotency_key: `run.sandbox_assigned:${runId}:${sandboxRef}`,
    })
    tx.runs.update(runId, { sandbox_ref: sandboxRef })
  })
}

function enqueueRunFinish(tx: Tx, runId: string, at: number): void {
  tx.jobs.enqueue({
    kind: RUN_FINISH_JOB,
    payload: { run_id: runId },
    run_at: at,
    max_attempts: JOB_MAX_ATTEMPTS,
    dedupe_key: `${RUN_FINISH_JOB}:${runId}`,
  })
}

export function endRun(ctx: Ctx, runId: string, errorClass: ErrorClass, actor: Actor): void {
  ctx.store.transact((tx) => {
    const run = requireRun(tx, runId)
    if (run.state === 'ended') return
    const at = ctx.now()
    const next: RunRow = { ...run, state: 'ended', error_class: errorClass, ended_at: at }
    appendEvent(tx, ctx, at, {
      type: 'run.ended',
      task_id: run.task_id,
      run_id: runId,
      actor,
      payload: { run: runContract(next), end: { kind: 'failed', error_class: errorClass, retry_at: null } },
      trace_id: requireTask(tx, run.task_id).trace_id,
      idempotency_key: `run.ended:${runId}`,
    })
    tx.runs.update(runId, next)
    enqueueRunFinish(tx, runId, at)
  })
}

// The committed event type of each reported event; null for adapter observations that only consume a sequence number.
const EVENT_TYPE: Record<RunEvent['type'], string | null> = {
  started: 'run.started',
  output: 'run.output',
  usage: 'run.usage',
  completed: 'run.ended',
  failed: 'run.ended',
  tool_call: null,
  tool_result: null,
  turn_ended: null,
  approval_request: null,
}

// The part of a committed payload that came from the report, to tell an exact retransmission from a conflicting reuse.
function storedContent(row: EventRow): string {
  // Payloads were checked against the Event contract when they were appended.
  const e = eventContract(row)
  if (e.type === 'run.started') return JSON.stringify(e.payload.run.session_ref)
  if (e.type === 'run.output') return JSON.stringify(e.payload.text)
  if (e.type === 'run.usage') return JSON.stringify({ turn_id: e.payload.turn_id, delta: e.payload.delta })
  if (e.type === 'run.ended') return JSON.stringify(e.payload.end)
  return ''
}

function reportedContent(e: RunEvent): string {
  if (e.type === 'started') return JSON.stringify(e.session_ref)
  if (e.type === 'output') return JSON.stringify(e.text)
  if (e.type === 'usage') {
    return JSON.stringify({ turn_id: e.turn_id, delta: { tokens: e.tokens, models: e.models, cost: e.cost } })
  }
  if (e.type === 'completed') return JSON.stringify({ kind: 'completed', result: e.result })
  if (e.type === 'failed') return JSON.stringify({ kind: 'failed', error_class: e.error_class, retry_at: e.retry_at })
  return ''
}

/** `tokens` is the sum of the known disjoint counters over every model in the delta (contracts, usage accounting). */
function checkTokens(e: Extract<RunEvent, { type: 'usage' }>): void {
  const known = e.models.reduce(
    (sum, m) => sum + m.input_tokens + m.output_tokens + m.cache_read_tokens + (m.cache_write_tokens ?? 0),
    0,
  )
  if (known !== e.tokens) {
    throw new TaskServiceError(
      'bad_request',
      `task service: usage of turn ${e.turn_id} says ${e.tokens} tokens, counters sum to ${known}`,
    )
  }
}

export function acceptRunReport(ctx: Ctx, runId: string, report: RunEventReport): ReportResult {
  const checked = validateRunEventReport(report)
  if (!checked.ok) throw new TaskServiceError('bad_request', `task service: ${checked.errors.join('; ')}`)
  const items = report.events
  for (let i = 1; i < items.length; i++) {
    if (items[i]!.local_seq <= items[i - 1]!.local_seq) {
      throw new TaskServiceError('bad_request', 'task service: local_seq must increase within a batch')
    }
  }
  if (items.some((item) => item.event.type === 'approval_request')) {
    throw new TaskServiceError('bad_request', 'task service: approval requests are refused in Phase 1')
  }

  return ctx.store.transact((tx): ReportResult => {
    let run = requireRun(tx, runId)
    if (report.incarnation !== run.incarnation) return { status: 'stale_incarnation' }
    let task: TaskRow = requireTask(tx, run.task_id)
    const prefix = `${runId}:${run.incarnation}:`
    const known = new Map<string, EventRow>()
    const countedTurns = new Set<string>()
    let acceptedSeq = 0
    for (const row of tx.events.forTask(task.id)) {
      const e = eventContract(row)
      if (e.run_id !== runId) continue
      if (e.idempotency_key.startsWith(prefix)) {
        known.set(e.idempotency_key, row)
        acceptedSeq = Math.max(acceptedSeq, Number(e.idempotency_key.slice(prefix.length)))
      }
      if (e.type === 'run.usage') countedTurns.add(e.payload.turn_id)
    }

    if (run.state === 'ended') {
      // Only an exact retransmission of an accepted batch is acknowledged; it changes nothing.
      if (items.length === 0) return { status: 'run_ended' }
      for (const item of items) {
        const stored = known.get(prefix + item.local_seq)
        const exact =
          EVENT_TYPE[item.event.type] === null
            ? item.local_seq <= acceptedSeq
            : stored !== undefined && storedContent(stored) === reportedContent(item.event)
        if (!exact) return { status: 'run_ended' }
      }
      return { status: 'accepted', accepted: 0, duplicates: items.length }
    }

    const at = ctx.now()
    const actor: Actor = { kind: 'agent_runner', ref: runId }
    let accepted = 0
    let duplicates = 0
    let ended = false
    for (const { local_seq, event } of items) {
      if (ended) throw new TaskServiceError('bad_request', 'task service: no event may follow the end of a run')
      const key = prefix + local_seq
      const type = EVENT_TYPE[event.type]
      if (type === null) {
        if (local_seq <= acceptedSeq) duplicates++
        else accepted++
        continue
      }
      const stored = known.get(key)
      if (stored !== undefined) {
        if (storedContent(stored) !== reportedContent(event)) {
          throw new TaskServiceError(
            'conflict',
            `task service: local_seq ${local_seq} was already used for other content`,
          )
        }
        duplicates++
        continue
      }
      const append = (payload: object): void => {
        appendEvent(tx, ctx, at, {
          type,
          task_id: task.id,
          run_id: runId,
          actor,
          payload,
          trace_id: task.trace_id,
          idempotency_key: key,
        })
      }
      switch (event.type) {
        case 'started':
          if (run.state !== 'starting') {
            throw new TaskServiceError('conflict', `task service: run ${runId} is ${run.state}, not starting`)
          }
          run = { ...run, state: 'running', session_ref: event.session_ref }
          append({ run: runContract(run) })
          if (task.state === 'queued') task = applyTransition(tx, ctx, task, 'running', {}, actor, at)
          break
        case 'output':
          append({ text: event.text })
          break
        case 'usage': {
          checkTokens(event)
          if (countedTurns.has(event.turn_id)) {
            duplicates++
            continue
          }
          countedTurns.add(event.turn_id)
          const delta = { tokens: event.tokens, models: event.models, cost: event.cost }
          run = { ...run, usage: addUsage(run.usage, delta) }
          append({ turn_id: event.turn_id, delta, run: runContract(run) })
          break
        }
        case 'completed':
          run = { ...run, state: 'ended', ended_at: at }
          append({ run: runContract(run), end: { kind: 'completed', result: event.result } })
          ended = true
          break
        case 'failed':
          run = { ...run, state: 'ended', error_class: event.error_class, ended_at: at }
          append({
            run: runContract(run),
            end: { kind: 'failed', error_class: event.error_class, retry_at: event.retry_at },
          })
          ended = true
          break
      }
      accepted++
    }
    tx.runs.update(runId, { ...run, last_heartbeat_at: at })
    if (ended) enqueueRunFinish(tx, runId, at)
    return { status: 'accepted', accepted, duplicates }
  })
}
