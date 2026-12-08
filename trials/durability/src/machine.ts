import { now } from './db.ts'
import type { Db } from './db.ts'

export const states = ['queued', 'running', 'waiting', 'running', 'completed'] as const
export type State = (typeof states)[number]
export interface Task {
  id: string
  state: State
  waiting_on: string | null
  version: number
  updated_at: number
}
export interface NewJob {
  kind: string
  payload: string
  run_at: number
  dedupe_key: string
}
export interface TaskJob {
  task_id: string
  step: number
}
export const waitMs = 4 * 60 * 60 * 1000

// Widen real transaction windows only in the process-kill trial.
function faultWindow(): void {
  const end = performance.now() + Number(process.env.CREW_FAULT_WINDOW_MS ?? 0)
  while (performance.now() < end) {
    /* deliberately synchronous until SIGKILL */
  }
}

// One transaction owns the event, row, follow-up job and idempotent effect.
export function transition(
  db: Db,
  taskId: string,
  to: State,
  opts: {
    waitingOn?: string
    job?: NewJob
    idempotencyKey: string
  },
): void {
  let changed = false
  db.transaction(() => {
    if (db.get('SELECT seq FROM event WHERE idempotency_key = ?', opts.idempotencyKey)) return
    const previous = db.get<Task>('SELECT * FROM task WHERE id = ?', taskId)
    const version = (previous?.version ?? 0) + 1
    if (states[version - 1] !== to || previous?.state === 'completed') {
      throw new Error(`Disallowed transition ${previous?.state ?? 'new'} -> ${to}`)
    }
    if ((to === 'waiting') !== (opts.waitingOn === 'timer')) throw new Error('Invalid wait reason')
    const task: Task = { id: taskId, state: to, waiting_on: opts.waitingOn ?? null, version, updated_at: now() }
    db.run(
      'INSERT INTO event(task_id, type, payload, idempotency_key, at) VALUES (?, ?, ?, ?, ?)',
      taskId,
      previous ? 'task.state_changed' : 'task.created',
      JSON.stringify({
        from: previous?.state ?? null,
        ...task,
        handler_version: process.env.CREW_HANDLER_VERSION ?? '1',
        ...(process.env.CREW_HANDLER_VERSION === '2' ? { resumed_by: 'v2' } : {}),
      }),
      opts.idempotencyKey,
      task.updated_at,
    )
    faultWindow()
    db.run(
      `INSERT INTO task VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET
      state=excluded.state, waiting_on=excluded.waiting_on, version=excluded.version, updated_at=excluded.updated_at`,
      taskId,
      task.state,
      task.waiting_on,
      task.version,
      task.updated_at,
    )
    faultWindow()
    db.run(
      `INSERT INTO effect VALUES (?, ?, 1) ON CONFLICT(task_id, step) DO UPDATE SET writes=writes+1`,
      taskId,
      version,
    )
    if (opts.job) {
      const job = opts.job
      db.run(
        'INSERT INTO job(kind, payload, run_at, dedupe_key) VALUES (?, ?, ?, ?)',
        job.kind,
        job.payload,
        job.run_at,
        job.dedupe_key,
      )
    }
    faultWindow()
    changed = true
  })
  if (changed && opts.job && opts.job.run_at <= now()) db.signal()
}

export function stepJob(taskId: string, step: number, runAt = now()): NewJob {
  return {
    kind: 'step',
    payload: JSON.stringify({ task_id: taskId, step }),
    run_at: runAt,
    dedupe_key: `${taskId}:${step}`,
  }
}

export function createTasks(db: Db, count: number): void {
  for (let i = 0; i < count; i++) {
    const id = `task_${i}`
    transition(db, id, 'queued', { idempotencyKey: `${id}:1`, job: stepJob(id, 2) })
  }
}

export function handleStep(db: Db, payload: string): void {
  const { task_id: taskId, step } = JSON.parse(payload) as TaskJob
  const to = states[step - 1]
  if (!to || step < 2) throw new Error(`Unknown step ${step}`)
  transition(db, taskId, to, {
    idempotencyKey: `${taskId}:${step}`,
    waitingOn: to === 'waiting' ? 'timer' : undefined,
    job: step < states.length ? stepJob(taskId, step + 1, now() + (to === 'waiting' ? waitMs : 0)) : undefined,
  })
}
