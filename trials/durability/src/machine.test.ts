import { afterEach, describe, expect, it, vi } from 'vitest'
import { drivers, now, openDb } from './db.ts'
import type { Db } from './db.ts'
import { createTasks, handleStep, stepJob, transition } from './machine.ts'
import { checkInvariants } from './invariants.ts'
import { startRunner } from './runner.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

for (const driver of drivers)
  describe(driver, () => {
    it('rolls back the event, row, effect and job together on an enqueue error', () => {
      const db = openDb(':memory:', driver)
      try {
        createTasks(db, 1)
        const snapshot = ['task', 'event', 'effect', 'job', 'row_change'].map((table) =>
          db.all(`SELECT * FROM ${table}`),
        )
        expect(() =>
          transition(db, 'task_0', 'running', {
            idempotencyKey: 'task_0:2',
            job: stepJob('task_0', 2),
          }),
        ).toThrow()
        expect(
          ['task', 'event', 'effect', 'job', 'row_change'].map((table) => db.all(`SELECT * FROM ${table}`)),
        ).toEqual(snapshot)
        handleStep(db, JSON.stringify({ task_id: 'task_0', step: 2 }))
        expect(db.all('SELECT seq FROM event')).toEqual([{ seq: 1 }, { seq: 2 }])
      } finally {
        db.close()
      }
    })

    it('repeats a handler without a second event, mutation, effect or follow-up job', () => {
      const db = openDb(':memory:', driver)
      try {
        createTasks(db, 1)
        const payload = JSON.stringify({ task_id: 'task_0', step: 2 })
        handleStep(db, payload)
        const snapshot = ['task', 'event', 'effect', 'job', 'row_change'].map((table) =>
          db.all(`SELECT * FROM ${table}`),
        )
        handleStep(db, payload)
        expect(
          ['task', 'event', 'effect', 'job', 'row_change'].map((table) => db.all(`SELECT * FROM ${table}`)),
        ).toEqual(snapshot)
        expect(() => transition(db, 'task_0', 'completed', { idempotencyKey: 'skip-wait' })).toThrow('Disallowed')
      } finally {
        db.close()
      }
    })

    it('folds driver rows and detects a row written without its event', () => {
      const db = openDb(':memory:', driver)
      const output = vi.spyOn(console, 'log').mockImplementation(() => {})
      try {
        createTasks(db, 1)
        for (let step = 2; step <= 5; step++) handleStep(db, JSON.stringify({ task_id: 'task_0', step }))
        db.run('DELETE FROM job')
        expect(checkInvariants(db, driver, 1)).toBe(true)
        db.run("UPDATE task SET updated_at=updated_at+1 WHERE id='task_0'")
        expect(checkInvariants(db, driver, 1)).toBe(false)
        expect(output.mock.calls.some(([line]) => String(line).includes('FAIL'))).toBe(true)
      } finally {
        db.close()
      }
    })

    it('rejects edits to the append-only event log', () => {
      const db = openDb(':memory:', driver)
      try {
        createTasks(db, 1)
        expect(() => db.run('UPDATE event SET type=?', 'changed')).toThrow('append-only')
        expect(() => db.run('DELETE FROM event')).toThrow('append-only')
      } finally {
        db.close()
      }
    })

    it('recovers an expired lease, retries with backoff and caps failed attempts', async () => {
      vi.useFakeTimers()
      const db = openDb(':memory:', driver)
      let attempts = 0
      let runner: ReturnType<typeof startRunner> | undefined
      try {
        db.run(
          `INSERT INTO job(kind, payload, run_at, lease_owner, lease_until) VALUES (?, ?, ?, ?, ?)`,
          'test',
          '{}',
          now(),
          'dead-worker',
          now() + 1000,
        )
        runner = startRunner(
          db,
          () => {
            attempts++
            throw new Error('injected handler failure')
          },
          { pollMs: 100 },
        )
        await vi.advanceTimersByTimeAsync(999)
        expect(attempts).toBe(0)
        await vi.advanceTimersByTimeAsync(10000)
        expect(attempts).toBe(5)
        expect(db.all('SELECT * FROM job')).toEqual([])
        expect(db.all('SELECT error FROM dead_job')).toEqual([{ error: 'Error: injected handler failure' }])
      } finally {
        runner?.stop()
        db.close()
      }
    })

    it('signals only after a committed transition and reads the offset clock', () => {
      vi.stubEnv('CREW_CLOCK_OFFSET_MS', '14400000')
      const db: Db = openDb(':memory:', driver)
      let signals = 0
      const unsubscribe = db.subscribe(() => {
        expect(db.all('SELECT * FROM event')).toHaveLength(1)
        expect(db.all('SELECT * FROM task')).toHaveLength(1)
        expect(db.all('SELECT * FROM job')).toHaveLength(1)
        signals++
      })
      try {
        createTasks(db, 1)
        createTasks(db, 1)
        expect(signals).toBe(1)
        const at = db.get<{ at: number }>('SELECT at FROM event')!.at
        expect(Math.abs(at - now())).toBeLessThan(100)
      } finally {
        unsubscribe()
        db.close()
      }
    })
  })
