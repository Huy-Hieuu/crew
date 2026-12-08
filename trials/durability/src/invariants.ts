import { isDeepStrictEqual } from 'node:util'
import { report } from './db.ts'
import type { Db } from './db.ts'
import { states } from './machine.ts'
import type { Task } from './machine.ts'

interface Event {
  seq: number
  task_id: string
  type: string
  payload: string
  at: number
}
function row(payload: Task): Task {
  return {
    id: payload.id,
    state: payload.state,
    waiting_on: payload.waiting_on,
    version: payload.version,
    updated_at: payload.updated_at,
  }
}

export function hasDurableOwners(db: Db, count: number): boolean {
  return (
    db.get<{ count: number }>('SELECT count(*) AS count FROM task')?.count === count &&
    db.get<{ count: number }>(`SELECT count(*) AS count FROM task WHERE state != 'completed' AND NOT EXISTS (
      SELECT 1 FROM job WHERE json_extract(job.payload, '$.task_id')=task.id
    )`)?.count === 0
  )
}

export function checkInvariants(db: Db, label: string, count: number): boolean {
  const tasks = db.all<Task>('SELECT * FROM task ORDER BY id')
  const events = db.all<Event>('SELECT * FROM event ORDER BY seq')
  const history = db.all<Task>('SELECT * FROM row_change ORDER BY rowid')
  const grouped = new Map<string, Event[]>()
  for (const event of events) {
    const list = grouped.get(event.task_id) ?? []
    list.push(event)
    grouped.set(event.task_id, list)
  }
  const checks = [
    report(
      `${label} completed exactly once`,
      tasks.length === count &&
        tasks.every(
          (task) =>
            task.state === 'completed' &&
            grouped.get(task.id)?.filter((event) => (JSON.parse(event.payload) as Task).state === 'completed')
              .length === 1,
        ),
      'terminal count differs',
    ),
    report(
      `${label} contiguous unique event seq`,
      events.length > 0 && events.every((event, index) => event.seq === index + 1),
      'gap or duplicate in global sequence',
    ),
    report(
      `${label} event fold equals task rows`,
      tasks.length === count &&
        grouped.size === count &&
        tasks.every((task) => {
          const list = grouped.get(task.id) ?? []
          let previous: Task | undefined
          for (const event of list) {
            const payload = JSON.parse(event.payload) as Task & { from: string | null }
            if (
              payload.version !== (previous?.version ?? 0) + 1 ||
              payload.state !== states[payload.version - 1] ||
              payload.from !== (previous?.state ?? null) ||
              payload.id !== event.task_id ||
              payload.updated_at !== event.at ||
              event.type !== (previous ? 'task.state_changed' : 'task.created')
            )
              return false
            previous = row(payload)
          }
          return isDeepStrictEqual(previous, row(task))
        }),
      'invalid event fold or row mismatch',
    ),
    report(
      `${label} every row change has an event`,
      history.length === events.length &&
        new Set(history.map((change) => `${change.id}:${change.version}`)).size === history.length &&
        history.every((change) => {
          const matching = (grouped.get(change.id) ?? []).filter((event) => {
            const payload = row(JSON.parse(event.payload) as Task)
            return isDeepStrictEqual(payload, row(change))
          })
          return matching.length === 1
        }),
      'independent row mutation audit differs from events',
    ),
    report(
      `${label} unfinished tasks have a job or timer`,
      hasDurableOwners(db, count),
      'non-terminal task has no durable owner',
    ),
    report(
      `${label} one effect per step`,
      db.get<{ count: number }>('SELECT count(*) AS count FROM effect')?.count === count * states.length &&
        db
          .all<{ task_id: string; writes: number; step: number }>('SELECT task_id, writes, step FROM effect')
          .every(
            (effect) =>
              grouped.has(effect.task_id) && effect.writes === 1 && effect.step >= 1 && effect.step <= states.length,
          ),
      'missing or duplicate effect',
    ),
    report(
      `${label} no dead or leftover jobs`,
      db.get<{ count: number }>('SELECT count(*) AS count FROM job')?.count === 0 &&
        db.get<{ count: number }>('SELECT count(*) AS count FROM dead_job')?.count === 0,
      'unhandled or failed job remains',
    ),
  ]
  return checks.every(Boolean)
}
