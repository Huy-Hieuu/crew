import type { Artifact } from '@crew/contracts'
import type { Db, SqlRow } from '../db.ts'

export type ArtifactRow = Omit<Artifact, 'created_at'> & { created_at: number }

function decode(r: SqlRow): ArtifactRow {
  return {
    id: r.id as string,
    crew_id: r.crew_id as string,
    task_id: r.task_id as string,
    run_id: r.run_id as string,
    name: r.name as string,
    media_type: r.media_type as string,
    size: r.size as number,
    sha256: r.sha256 as string,
    storage_ref: r.storage_ref as string,
    trust: r.trust as ArtifactRow['trust'],
    created_at: r.created_at as number,
  }
}

export function artifactsRead(db: Db) {
  return {
    get(id: string): ArtifactRow | null {
      const r = db.get('SELECT * FROM artifacts WHERE id = ?', id)
      return r === undefined ? null : decode(r)
    },
    forTask(taskId: string): ArtifactRow[] {
      return db.all('SELECT * FROM artifacts WHERE task_id = ? ORDER BY created_at, id', taskId).map(decode)
    },
  }
}

export function artifactsWrite(db: Db) {
  return {
    ...artifactsRead(db),
    insert(row: ArtifactRow): void {
      db.insert('artifacts', { ...row })
    },
  }
}
