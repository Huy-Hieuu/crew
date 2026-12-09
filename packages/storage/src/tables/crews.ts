import type { Crew } from '@crew/contracts'
import type { Db, SqlRow } from '../db.ts'

export type CrewRow = Omit<Crew, 'created_at'> & { created_at: number }

function decode(r: SqlRow): CrewRow {
  return {
    id: r.id as string,
    crew_id: r.crew_id as string,
    name: r.name as string,
    owner: r.owner as string,
    concurrency_cap: r.concurrency_cap as number,
    status: r.status as CrewRow['status'],
    created_at: r.created_at as number,
  }
}

export function crewsRead(db: Db) {
  return {
    get(id: string): CrewRow | null {
      const r = db.get('SELECT * FROM crews WHERE id = ?', id)
      return r === undefined ? null : decode(r)
    },
  }
}

export function crewsWrite(db: Db) {
  return {
    ...crewsRead(db),
    insert(row: CrewRow): void {
      db.insert('crews', { ...row })
    },
  }
}
