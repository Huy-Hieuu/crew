import { describe, expect, it } from 'vitest'
import { createDurableRunner } from './index.ts'
import { enqueue, stores, until } from './test-fixtures.ts'

const open = stores()

describe('crash', () => {
  it('leaves an unfinished job claimable after its lease, and a second runner completes it once', async () => {
    const { store: a, home } = open()
    const { store: b } = open(home)
    const crashed = createDurableRunner(a, { owner: 'crashed', concurrency: 1, leaseMs: 150, pollMs: 0 })
    let runs = 0
    let completions = 0
    // The first process never finishes: it stalls until its lease is gone, then writes nothing.
    crashed.register('k', (_job, { signal }) => {
      runs += 1
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
    })
    crashed.start()
    const id = enqueue(a, 'k')
    await until(() => runs === 1)
    await crashed.stop()
    expect(runs).toBe(1)
    expect(b.read((r) => r.jobs.list())).toMatchObject([{ id, lease_owner: 'crashed', attempts: 1 }])

    const survivor = createDurableRunner(b, { owner: 'survivor', concurrency: 1, leaseMs: 30_000, pollMs: 50 })
    survivor.register('k', async () => {
      runs += 1
      completions += 1
    })
    survivor.start()
    await survivor.idle()
    await survivor.stop()
    expect(runs).toBeGreaterThanOrEqual(2)
    expect(completions).toBe(1)
    expect(b.read((r) => r.jobs.list())).toEqual([])
  })
})
