import { describe, expect, it } from 'vitest'
import { createDurableRunner } from './index.ts'
import { enqueue, stores } from './test-fixtures.ts'

const open = stores()

describe('delayed job', () => {
  it('starts a job due 200 ms ahead between 200 and 300 ms later, with the poll off', async () => {
    const { store } = open()
    const runner = createDurableRunner(store, { owner: 'w1', concurrency: 1, leaseMs: 30_000, pollMs: 0 })
    let started!: (t: number) => void
    const startedAt = new Promise<number>((r) => (started = r))
    runner.register('k', async () => started(Date.now()))
    runner.start()
    const t0 = Date.now()
    enqueue(store, 'k', t0 + 200)
    const elapsed = (await startedAt) - t0
    expect(elapsed).toBeGreaterThanOrEqual(200)
    expect(elapsed).toBeLessThanOrEqual(300)
    await runner.stop()
  })
})
