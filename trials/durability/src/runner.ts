import { randomUUID } from 'node:crypto'
import { now } from './db.ts'
import type { Db } from './db.ts'

export interface Job {
  id: number
  kind: string
  payload: string
  run_at: number
  attempts: number
  lease_owner: string | null
  lease_until: number | null
}

export function startRunner(
  db: Db,
  handle: (job: Job) => void,
  opts: {
    signal?: boolean
    pollMs?: number
    onStart?: (job: Job) => void
  } = {},
): { stop(): void } {
  const owner = randomUUID()
  let scheduled: NodeJS.Immediate | undefined
  let stopped = false
  function schedule(): void {
    if (!stopped && !scheduled) scheduled = setImmediate(pump)
  }
  function pump(): void {
    scheduled = undefined
    if (stopped) return
    const job = db.transaction(() => {
      const at = now()
      const next = db.get<Job>(
        `SELECT * FROM job WHERE run_at <= ? AND
        (lease_until IS NULL OR lease_until < ?) ORDER BY run_at, id LIMIT 1`,
        at,
        at,
      )
      if (!next) return
      db.run(
        `UPDATE job SET lease_owner=?, lease_until=?, attempts=attempts+1
        WHERE id=? AND (lease_until IS NULL OR lease_until < ?)`,
        owner,
        at + 1000,
        next.id,
        at,
      )
      return db.get<Job>('SELECT * FROM job WHERE id=? AND lease_owner=?', next.id, owner)
    })
    if (!job) return
    try {
      opts.onStart?.(job)
      handle(job)
      db.run('DELETE FROM job WHERE id=? AND lease_owner=?', job.id, owner)
    } catch (error) {
      db.transaction(() => {
        if (job.attempts >= 5) {
          db.run('INSERT INTO dead_job VALUES (?, ?, ?)', job.id, job.payload, String(error))
          db.run('DELETE FROM job WHERE id=? AND lease_owner=?', job.id, owner)
        } else {
          db.run(
            `UPDATE job SET run_at=?, lease_owner=NULL, lease_until=NULL WHERE id=? AND lease_owner=?`,
            now() + Math.min(100 * 2 ** job.attempts, 2000),
            job.id,
            owner,
          )
        }
      })
    }
    schedule()
  }
  const unsubscribe = opts.signal === false ? () => {} : db.subscribe(schedule)
  const poll = setInterval(schedule, opts.pollMs ?? 2000)
  schedule() // One recovery scan at process startup.
  return {
    stop: () => {
      stopped = true
      clearInterval(poll)
      if (scheduled) clearImmediate(scheduled)
      unsubscribe()
    },
  }
}
