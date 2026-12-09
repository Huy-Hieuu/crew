import type { Db, SqlRow, TxChanges } from '../db.ts'
import { json, noteJobDue, parse } from '../db.ts'

export interface Job {
  id: number
  crew_id: string
  kind: string
  payload: unknown
  run_at: number
  attempts: number
  max_attempts: number
  lease_owner: string | null
  lease_until: number | null
  last_error: string | null
  failed_at: number | null
  dedupe_key: string | null
  created_at: number
}

export interface NewJob {
  kind: string
  payload: unknown
  run_at: number
  max_attempts: number
  dedupe_key?: string | null
}

function decode(r: SqlRow): Job {
  return {
    id: r.id as number,
    crew_id: r.crew_id as string,
    kind: r.kind as string,
    payload: parse(r.payload),
    run_at: r.run_at as number,
    attempts: r.attempts as number,
    max_attempts: r.max_attempts as number,
    lease_owner: r.lease_owner as string | null,
    lease_until: r.lease_until as number | null,
    last_error: r.last_error as string | null,
    failed_at: r.failed_at as number | null,
    dedupe_key: r.dedupe_key as string | null,
    created_at: r.created_at as number,
  }
}

export function jobsRead(db: Db) {
  return {
    // The earliest time a live job can be claimed: its run_at, or the end of a lease still held.
    nextDueAt(): number | null {
      const r = db.get(
        `SELECT MIN(MAX(run_at, COALESCE(lease_until, run_at))) AS due FROM jobs WHERE failed_at IS NULL`,
      )
      return (r?.due as number | null | undefined) ?? null
    },
    list(): Job[] {
      return db.all('SELECT * FROM jobs ORDER BY run_at, id').map(decode)
    },
  }
}

function requireLease(db: Db, id: number, owner: string, changes: number, action: string): void {
  if (changes === 1) return
  const r = db.get('SELECT lease_owner FROM jobs WHERE id = ?', id)
  const holder = r === undefined ? 'missing' : `leased by ${String(r.lease_owner)}`
  throw new Error(`jobs: ${owner} cannot ${action} job ${id} (${holder})`)
}

export function jobsWrite(db: Db, changes: TxChanges) {
  return {
    ...jobsRead(db),
    enqueue(j: NewJob): { id: number; duplicate: boolean } {
      const dedupeKey = j.dedupe_key ?? null
      if (dedupeKey !== null) {
        const existing = db.get('SELECT id FROM jobs WHERE dedupe_key = ?', dedupeKey)
        if (existing !== undefined) return { id: existing.id as number, duplicate: true }
      }
      const { lastInsertRowid: id } = db.insert('jobs', {
        crew_id: db.crewId,
        kind: j.kind,
        payload: json(j.payload),
        run_at: j.run_at,
        attempts: 0,
        max_attempts: j.max_attempts,
        dedupe_key: dedupeKey,
        created_at: db.now(),
      })
      changes.jobsEnqueued += 1
      noteJobDue(changes, j.run_at)
      return { id, duplicate: false }
    },
    // One statement: leases due, live jobs that are unleased or whose lease expired, and counts the attempt.
    claimDue(now: number, owner: string, leaseMs: number, limit: number): Job[] {
      return db
        .all(
          `UPDATE jobs SET lease_owner = ?, lease_until = ?, attempts = attempts + 1
           WHERE id IN (
             SELECT id FROM jobs
             WHERE run_at <= ? AND failed_at IS NULL AND (lease_until IS NULL OR lease_until <= ?)
             ORDER BY run_at, id LIMIT ?
           )
           RETURNING *`,
          owner,
          now + leaseMs,
          now,
          now,
          limit,
        )
        .map(decode)
        .sort((a, b) => a.run_at - b.run_at || a.id - b.id)
    },
    extendLease(id: number, owner: string, until: number): boolean {
      return (
        db.run(
          'UPDATE jobs SET lease_until = ? WHERE id = ? AND lease_owner = ? AND failed_at IS NULL',
          until,
          id,
          owner,
        ).changes === 1
      )
    },
    complete(id: number, owner: string): void {
      const { changes: n } = db.run('DELETE FROM jobs WHERE id = ? AND lease_owner = ?', id, owner)
      requireLease(db, id, owner, n, 'complete')
    },
    reschedule(id: number, owner: string, runAt: number, error: string): void {
      const { changes: n } = db.run(
        `UPDATE jobs SET run_at = ?, last_error = ?, lease_owner = NULL, lease_until = NULL
         WHERE id = ? AND lease_owner = ? AND failed_at IS NULL`,
        runAt,
        error,
        id,
        owner,
      )
      requireLease(db, id, owner, n, 'reschedule')
      noteJobDue(changes, runAt)
    },
    fail(id: number, owner: string, error: string): void {
      const { changes: n } = db.run(
        `UPDATE jobs SET failed_at = ?, last_error = ?, lease_owner = NULL, lease_until = NULL
         WHERE id = ? AND lease_owner = ? AND failed_at IS NULL`,
        db.now(),
        error,
        id,
        owner,
      )
      requireLease(db, id, owner, n, 'fail')
    },
  }
}
