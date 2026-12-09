// Shared pieces of the Task Service: row to contract conversion, validated event appends, usage arithmetic.
import { canTransition, isTerminal, validateEvent } from '@crew/contracts'
import type { Artifact, Event, Outcome, Result, Run, Task, TaskState, UsageTotals, WaitingOn } from '@crew/contracts'
import type { ArtifactRow, CrewStore, EventRow, ReadTx, RunRow, TaskRow, Tx } from '@crew/storage'

export type Actor = Event['actor']

/** Job kinds the Task Service enqueues, and how often the Durable Runner may try each before it gives up. */
export const TASK_START_JOB = 'task.start'
export const RUN_FINISH_JOB = 'run.finish'
export const JOB_MAX_ATTEMPTS = 10

export type TaskServiceErrorCode = 'not_found' | 'conflict' | 'bad_request'

/** A refused command; `code` tells the Crew API which answer to give. */
export class TaskServiceError extends Error {
  readonly code: TaskServiceErrorCode

  constructor(code: TaskServiceErrorCode, message: string) {
    super(message)
    this.name = 'TaskServiceError'
    this.code = code
  }
}

export interface TransitionDetail {
  waitingOn?: WaitingOn
  outcome?: Outcome
  result?: Result
}

export interface Ctx {
  store: CrewStore
  crewId: string
  now: () => number
  newId: (prefix: string) => string
  /** forwarded_at of each recorded call, kept until its return is recorded. */
  forwardedAt: Map<string, number | null>
}

/** UTC ISO 8601 with exactly three fractional digits, as every contract timestamp. */
export function iso(ms: number): string {
  return new Date(ms).toISOString()
}

/** The Task contract; event snapshots leave out trace_id and the timestamps, which the envelope supplies. */
export function taskContract(row: TaskRow, withMeta: boolean): Task {
  const { trace_id, created_at, updated_at, ...task } = row
  if (!withMeta) return task
  return { ...task, trace_id, created_at: iso(created_at), updated_at: iso(updated_at) }
}

export function runContract(row: RunRow): Run {
  const run: Run & { last_heartbeat_at?: number | null } = {
    ...row,
    created_at: iso(row.created_at),
    ended_at: row.ended_at === null ? null : iso(row.ended_at),
  }
  // Heartbeats are liveness, not part of the Run contract (design 6.2).
  delete run.last_heartbeat_at
  return run
}

export function artifactContract(row: ArtifactRow): Artifact {
  return { ...row, created_at: iso(row.created_at) }
}

export function eventContract(row: EventRow): Event {
  return { ...row, at: iso(row.at), payload: row.payload as object } as Event
}

export interface AppendInput {
  type: string
  task_id: string | null
  run_id: string | null
  actor: Actor
  payload: object
  trace_id: string
  idempotency_key: string
}

/** Validates the envelope against the Event contract, then appends it. Returns whether the key was already used. */
export function appendEvent(tx: Tx, ctx: Ctx, at: number, e: AppendInput): { seq: number; duplicate: boolean } {
  const envelope = { seq: tx.events.lastSeq() + 1, crew_id: ctx.crewId, at: iso(at), ...e }
  const checked = validateEvent(envelope)
  if (!checked.ok) {
    throw new TaskServiceError(
      'bad_request',
      `task service: ${e.type} event breaks the contract: ${checked.errors.join('; ')}`,
    )
  }
  return tx.events.append({ ...e, crew_id: ctx.crewId, at })
}

export function requireTask(tx: Tx, taskId: string): TaskRow {
  const task = tx.tasks.get(taskId)
  if (task === null) throw new TaskServiceError('not_found', `task service: no task ${taskId}`)
  return task
}

export function requireRun(tx: Tx, runId: string): RunRow {
  const run = tx.runs.get(runId)
  if (run === null) throw new TaskServiceError('not_found', `task service: no run ${runId}`)
  return run
}

export function zeroUsage(): UsageTotals {
  return { tokens: 0, models: [], cost: null }
}

function sumOrNull(a: number | null, b: number | null): number | null {
  return a === null || b === null ? null : a + b
}

/** Adds a turn's usage delta to the run's totals; models are grouped by name and an unknown count stays unknown. */
export function addUsage(total: UsageTotals, delta: UsageTotals): UsageTotals {
  const models = total.models.map((m) => ({ ...m }))
  for (const d of delta.models) {
    const m = models.find((x) => x.model === d.model)
    if (m === undefined) {
      models.push({ ...d })
      continue
    }
    m.input_tokens += d.input_tokens
    m.output_tokens += d.output_tokens
    m.cache_read_tokens += d.cache_read_tokens
    m.cache_write_tokens = sumOrNull(m.cache_write_tokens, d.cache_write_tokens)
  }
  const cost = total.cost === null && delta.cost === null ? null : (total.cost ?? 0) + (delta.cost ?? 0)
  return { tokens: total.tokens + delta.tokens, models, cost }
}

/** Every page of a newest-first task listing. */
export function allTasks(r: ReadTx): TaskRow[] {
  const out: TaskRow[] = []
  for (;;) {
    const before = out.at(-1)?.id
    const page = r.tasks.list(before === undefined ? { limit: 500 } : { before, limit: 500 })
    out.push(...page)
    if (page.length < 500) return out
  }
}

/**
 * Changes a task's state inside an open transaction, refusing an edge design 5.2 does not allow.
 * Each state carries exactly the fields the Task contract requires of it: waiting_on, outcome or result.
 */
export function applyTransition(
  tx: Tx,
  ctx: Ctx,
  task: TaskRow,
  to: TaskState,
  detail: TransitionDetail,
  actor: Actor,
  at: number,
): TaskRow {
  if (isTerminal(task.state)) {
    throw new TaskServiceError('conflict', `task service: task ${task.id} is ${task.state} and cannot change`)
  }
  if (!canTransition(task.state, to)) {
    throw new TaskServiceError('conflict', `task service: task ${task.id} cannot go from ${task.state} to ${to}`)
  }
  const need = (field: keyof TransitionDetail, state: TaskState): void => {
    if ((to === state) !== (detail[field] !== undefined)) {
      throw new TaskServiceError(
        'bad_request',
        to === state ? `task service: ${state} needs ${field}` : `task service: ${field} is only for ${state}`,
      )
    }
  }
  need('waitingOn', 'waiting')
  need('outcome', 'failed')
  need('result', 'completed')
  if (detail.result !== undefined) {
    const own = new Set(tx.artifacts.forTask(task.id).map((a) => a.id))
    const missing = detail.result.artifact_ids.filter((id) => !own.has(id))
    if (missing.length > 0) {
      throw new TaskServiceError('bad_request', `task service: result names unknown artifacts ${missing.join(', ')}`)
    }
  }
  const next: TaskRow = {
    ...task,
    state: to,
    waiting_on: detail.waitingOn ?? null,
    outcome: detail.outcome ?? null,
    result: detail.result ?? null,
    updated_at: at,
  }
  const seq = tx.events.lastSeq() + 1
  appendEvent(tx, ctx, at, {
    type: 'task.state_changed',
    task_id: task.id,
    run_id: null,
    actor,
    payload: { from: task.state, task: taskContract(next, false) },
    trace_id: task.trace_id,
    idempotency_key: `task.state_changed:${task.id}:${seq}`,
  })
  tx.tasks.update(task.id, next)
  return next
}
