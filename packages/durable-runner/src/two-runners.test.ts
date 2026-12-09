import { describe, expect, it } from 'vitest'
import { createDurableRunner } from './index.ts'
import { stores } from './test-fixtures.ts'

const open = stores()

describe('two runners', () => {
  it('completes 500 jobs once each, never running one in both at once', { timeout: 60_000 }, async () => {
    const { store: a, home } = open()
    const { store: b } = open(home)
    const runningNow = new Set<number>()
    const runs = new Map<number, number>()
    const overlaps: number[] = []
    const perRunner = { a: 0, b: 0 }
    const runners = (
      [
        ['a', a],
        ['b', b],
      ] as const
    ).map(([name, store]) => {
      const r = createDurableRunner(store, { owner: name, concurrency: 8, leaseMs: 30_000, pollMs: 20 })
      r.register('k', async (job) => {
        if (runningNow.has(job.id)) overlaps.push(job.id)
        runningNow.add(job.id)
        runs.set(job.id, (runs.get(job.id) ?? 0) + 1)
        perRunner[name] += 1
        await new Promise((res) => setImmediate(res))
        runningNow.delete(job.id)
      })
      return r
    })
    for (const r of runners) r.start()
    const now = Date.now()
    const ids = a.transact((tx) =>
      Array.from(
        { length: 500 },
        (_, i) => tx.jobs.enqueue({ kind: 'k', payload: { i }, run_at: now, max_attempts: 5 }).id,
      ),
    )
    for (const r of runners) await r.idle()
    for (const r of runners) await r.stop()
    expect(overlaps).toEqual([])
    expect([...runs.keys()].sort((x, y) => x - y)).toEqual(ids)
    expect([...runs.values()].every((n) => n === 1)).toBe(true)
    expect(perRunner.a + perRunner.b).toBe(500)
    expect(a.read((r) => r.jobs.list())).toEqual([])
  })
})
