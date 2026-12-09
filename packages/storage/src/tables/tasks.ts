import type { Task } from '@crew/contracts'
import type { Db, SqlRow } from '../db.ts'
import { defined, json, jsonOrNull, parse, parseOrNull } from '../db.ts'

export type TaskRow = Omit<Task, 'trace_id' | 'created_at' | 'updated_at'> & {
  trace_id: string
  created_at: number
  updated_at: number
}

function encode(row: Partial<TaskRow>): SqlRow {
  const { origin, inputs, done_when, authority, depends_on, result, ...plain } = row
  return defined({
    ...plain,
    origin_kind: origin?.kind,
    origin_ref: origin?.ref,
    inputs: inputs === undefined ? undefined : json(inputs),
    done_when: done_when === undefined ? undefined : json(done_when),
    authority: authority === undefined ? undefined : json(authority),
    depends_on: depends_on === undefined ? undefined : json(depends_on),
    result: result === undefined ? undefined : jsonOrNull(result),
  })
}

function decode(r: SqlRow): TaskRow {
  return {
    id: r.id as string,
    crew_id: r.crew_id as string,
    root_id: r.root_id as string,
    parent_id: r.parent_id as string | null,
    origin: { kind: r.origin_kind as TaskRow['origin']['kind'], ref: r.origin_ref as string },
    assignee_bot_id: r.assignee_bot_id as string,
    title: r.title as string,
    intent: r.intent as string,
    spec: r.spec as string,
    inputs: parse(r.inputs),
    done_when: parse(r.done_when),
    authority: parse(r.authority),
    depends_on: parse(r.depends_on),
    idempotency_key: r.idempotency_key as string,
    state: r.state as TaskRow['state'],
    waiting_on: r.waiting_on as TaskRow['waiting_on'],
    outcome: r.outcome as TaskRow['outcome'],
    result: parseOrNull(r.result),
    trace_id: r.trace_id as string,
    created_at: r.created_at as number,
    updated_at: r.updated_at as number,
  }
}

export function tasksRead(db: Db) {
  return {
    get(id: string): TaskRow | null {
      const r = db.get('SELECT * FROM tasks WHERE id = ?', id)
      return r === undefined ? null : decode(r)
    },
    byIdempotencyKey(key: string): TaskRow | null {
      const r = db.get('SELECT * FROM tasks WHERE idempotency_key = ?', key)
      return r === undefined ? null : decode(r)
    },
    // Newest first; `before` is the id of the last task of the previous page.
    list(q: { before?: string; limit: number }): TaskRow[] {
      if (q.before === undefined) {
        return db.all('SELECT * FROM tasks ORDER BY created_at DESC, id DESC LIMIT ?', q.limit).map(decode)
      }
      return db
        .all(
          `SELECT t.* FROM tasks t, (SELECT created_at, id FROM tasks WHERE id = ?) b
           WHERE t.created_at < b.created_at OR (t.created_at = b.created_at AND t.id < b.id)
           ORDER BY t.created_at DESC, t.id DESC LIMIT ?`,
          q.before,
          q.limit,
        )
        .map(decode)
    },
  }
}

export function tasksWrite(db: Db) {
  return {
    ...tasksRead(db),
    insert(row: TaskRow): void {
      db.insert('tasks', encode(row))
    },
    update(id: string, patch: Partial<TaskRow>): void {
      db.update('tasks', 'id', id, encode(patch))
    },
  }
}
