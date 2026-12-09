import { describe, expect, it } from 'vitest'
import { createDurableRunner } from './index.ts'
import { enqueue, stores } from './test-fixtures.ts'

const open = stores()

describe('commit signal', () => {
  it('starts a job enqueued in a committed transaction within 50 ms, with the poll at 60 s', async () => {
    const { store } = open()
    const runner = createDurableRunner(store, { owner: 'w1', concurrency: 4, leaseMs: 30_000, pollMs: 60_000 })
    let started!: (t: number) => void
    const startedAt = new Promise<number>((r) => (started = r))
    runner.register('k', async () => started(performance.now()))
    runner.start()
    await runner.idle()
    const t0 = performance.now()
    enqueue(store, 'k')
    expect((await startedAt) - t0).toBeLessThan(50)
    await runner.idle()
    expect(store.read((r) => r.jobs.list())).toEqual([])
    await runner.stop()
  })
})
