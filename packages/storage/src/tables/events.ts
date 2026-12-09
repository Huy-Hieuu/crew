import type { Event } from '@crew/contracts'
import type { Db, SqlRow, TxChanges } from '../db.ts'
import { json, parse } from '../db.ts'

// A stored Event envelope; the Task Service checks payloads against the contract before appending.
export interface EventRow {
  seq: number
  crew_id: string
  task_id: string | null
  run_id: string | null
  type: string
  actor: Event['actor']
  payload: unknown
  trace_id: string
  idempotency_key: string
  at: number
}

export type NewEvent = Omit<EventRow, 'seq'>

function decode(r: SqlRow): EventRow {
  return {
    seq: r.seq as number,
    crew_id: r.crew_id as string,
    task_id: r.task_id as string | null,
    run_id: r.run_id as string | null,
    type: r.type as string,
    actor: parse(r.actor),
    payload: parse(r.payload),
    trace_id: r.trace_id as string,
    idempotency_key: r.idempotency_key as string,
    at: r.at as number,
  }
}

export function eventsRead(db: Db) {
  return {
    after(seq: number, limit: number): EventRow[] {
      return db.all('SELECT * FROM events WHERE seq > ? ORDER BY seq LIMIT ?', seq, limit).map(decode)
    },
    forTask(taskId: string): EventRow[] {
      return db.all('SELECT * FROM events WHERE task_id = ? ORDER BY seq', taskId).map(decode)
    },
    lastSeq(): number {
      return (db.get('SELECT COALESCE(MAX(seq), 0) AS seq FROM events')?.seq as number | undefined) ?? 0
    },
  }
}

export function eventsWrite(db: Db, changes: TxChanges) {
  return {
    ...eventsRead(db),
    append(e: NewEvent): { seq: number; duplicate: boolean } {
      const existing = db.get('SELECT seq FROM events WHERE idempotency_key = ?', e.idempotency_key)
      if (existing !== undefined) return { seq: existing.seq as number, duplicate: true }
      const { lastInsertRowid: seq } = db.insert('events', {
        crew_id: e.crew_id,
        task_id: e.task_id,
        run_id: e.run_id,
        type: e.type,
        actor: json(e.actor),
        payload: json(e.payload),
        trace_id: e.trace_id,
        idempotency_key: e.idempotency_key,
        at: e.at,
      })
      changes.firstSeq ??= seq
      changes.lastSeq = seq
      return { seq, duplicate: false }
    },
  }
}
