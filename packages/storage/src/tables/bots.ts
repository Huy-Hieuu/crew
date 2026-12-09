import type { Bot } from '@crew/contracts'
import type { Db, SqlRow } from '../db.ts'
import { defined, json, parse } from '../db.ts'

export type BotRow = Omit<Bot, 'created_at' | 'updated_at'> & { created_at: number; updated_at: number }

function encode(row: Partial<BotRow>): SqlRow {
  return defined({
    ...row,
    permission_profile: row.permission_profile === undefined ? undefined : json(row.permission_profile),
  })
}

function decode(r: SqlRow): BotRow {
  return {
    id: r.id as string,
    crew_id: r.crew_id as string,
    role: r.role as BotRow['role'],
    name: r.name as string,
    mission: r.mission as string,
    backend: r.backend as string,
    model: r.model as string,
    permission_profile: parse(r.permission_profile),
    volume_ref: r.volume_ref as string,
    status: r.status as BotRow['status'],
    created_by: r.created_by as string,
    created_at: r.created_at as number,
    updated_at: r.updated_at as number,
  }
}

export function botsRead(db: Db) {
  return {
    get(id: string): BotRow | null {
      const r = db.get('SELECT * FROM bots WHERE id = ?', id)
      return r === undefined ? null : decode(r)
    },
    list(): BotRow[] {
      return db.all('SELECT * FROM bots ORDER BY created_at, id').map(decode)
    },
  }
}

export function botsWrite(db: Db) {
  return {
    ...botsRead(db),
    insert(row: BotRow): void {
      db.insert('bots', encode(row))
    },
    update(id: string, patch: Partial<BotRow>): void {
      db.update('bots', 'id', id, encode(patch))
    },
  }
}
