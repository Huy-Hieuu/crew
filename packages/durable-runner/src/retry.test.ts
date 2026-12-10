import { describe, expect, it } from 'vitest'
import { backoffDelay, createDurableRunner } from './index.ts'
import { enqueue, stores, until } from './test-fixtures.ts'

const open = stores()
const backoff = { baseMs: 20, capMs: 1_000 }

describe('retries', () => {
  it('starts a retry that is due at once, without waiting for the lease or a poll', async () => {
    const { store } = open()
    const runner = createDurableRunner(store, { owner: 'w1', concurrency: 2, leaseMs: 30_000, pollMs: 0 })
    let runs = 0
    runner.register(
      'k',
      async () => {
        runs += 1
        if (runs === 1) throw new Error('boom')
      },
      // A zero delay makes the rescheduled job due when its commit wakes the runner, before the first run settles.
      { backoff: { baseMs: 0, capMs: 0 } },
    )
    runner.start()
    enqueue(store, 'k')
    await until(() => store.read((r) => r.jobs.list()).length === 0, 2_000)
    expect(runs).toBe(2)
    await runner.stop()
  })

  it('reruns a failing handler with growing delays until it succeeds', async () => {
    const { store } = open()
    const runner = createDurableRunner(store, { owner: 'w1', concurrency: 1, leaseMs: 30_000, pollMs: 0 })
    const starts: number[] = []
    runner.register(
      'k',
      async () => {
        starts.push(Date.now())
        if (starts.length < 3) throw new Error(`boom ${starts.length}`)
      },
      { backoff },
    )
    runner.start()
    enqueue(store, 'k')
    await until(() => store.read((r) => r.jobs.list()).length === 0)
    expect(starts).toHaveLength(3)
    const gap1 = starts[1]! - starts[0]!
    const gap2 = starts[2]! - starts[1]!
    expect(gap1).toBeGreaterThanOrEqual(10)
    expect(gap2).toBeGreaterThanOrEqual(20)
    expect(store.read((r) => r.jobs.list())).toEqual([])
    await runner.stop()
  })

  it('fails the job with its last error after maxAttempts', async () => {
    const { store } = open()
    const runner = createDurableRunner(store, { owner: 'w1', concurrency: 1, leaseMs: 30_000, pollMs: 0 })
    let runs = 0
    runner.register(
      'k',
      async () => {
        runs += 1
        throw new Error(`boom ${runs}`)
      },
      { backoff, maxAttempts: 3 },
    )
    runner.start()
    const id = enqueue(store, 'k', Date.now(), 10)
    await until(() => store.read((r) => r.jobs.list())[0]?.failed_at != null)
    expect(runs).toBe(3)
    const [job] = store.read((r) => r.jobs.list())
    expect(job).toMatchObject({ id, attempts: 3, last_error: 'boom 3', lease_owner: null })
    expect(job!.failed_at).not.toBeNull()
    await runner.stop()
  })

  it('backoff grows exponentially within jitter and stays under the cap', () => {
    for (let a = 1; a < 6; a++) {
      expect(backoffDelay(a + 1, backoff, () => 0)).toBeGreaterThanOrEqual(backoffDelay(a, backoff, () => 1))
    }
    expect(backoffDelay(30, backoff, () => 1)).toBe(1_000)
  })
})
