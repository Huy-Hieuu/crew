import type { Run } from '@crew/contracts'
import type { Db, SqlRow } from '../db.ts'
import { defined, json, jsonOrNull, parse, parseOrNull } from '../db.ts'

export type RunRow = Omit<Run, 'created_at' | 'ended_at'> & {
  last_heartbeat_at: number | null
  created_at: number
  ended_at: number | null
}

function encode(row: Partial<RunRow>): SqlRow {
  return defined({
    ...row,
    session_ref: row.session_ref === undefined ? undefined : jsonOrNull(row.session_ref),
    usage: row.usage === undefined ? undefined : json(row.usage),
  })
}

function decode(r: SqlRow): RunRow {
  return {
    id: r.id as string,
    crew_id: r.crew_id as string,
    task_id: r.task_id as string,
    attempt: r.attempt as number,
    incarnation: r.incarnation as string,
    backend: r.backend as string,
    session_ref: parseOrNull(r.session_ref),
    sandbox_ref: r.sandbox_ref as string | null,
    workspace_ref: r.workspace_ref as string | null,
    state: r.state as RunRow['state'],
    last_heartbeat_at: r.last_heartbeat_at as number | null,
    usage: parse(r.usage),
    error_class: r.error_class as RunRow['error_class'],
    created_at: r.created_at as number,
    ended_at: r.ended_at as number | null,
  }
}

export function runsRead(db: Db) {
  return {
    get(id: string): RunRow | null {
      const r = db.get('SELECT * FROM runs WHERE id = ?', id)
      return r === undefined ? null : decode(r)
    },
    forTask(taskId: string): RunRow[] {
      return db.all('SELECT * FROM runs WHERE task_id = ? ORDER BY attempt', taskId).map(decode)
    },
  }
}

export function runsWrite(db: Db) {
  return {
    ...runsRead(db),
    insert(row: RunRow): void {
      db.insert('runs', encode(row))
    },
    update(id: string, patch: Partial<RunRow>): void {
      db.update('runs', 'id', id, encode(patch))
    },
  }
}
