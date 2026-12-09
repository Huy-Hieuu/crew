import { describe, expect, it } from 'vitest'
import { createDurableRunner } from './index.ts'
import { enqueue, stores } from './test-fixtures.ts'

const open = stores()

// docs/trials/durability.md: node:sqlite, synchronous=FULL, commit signal p95 1.034 ms.
const TRIAL_P95_MS = 1.034
const WARMUP = 100
const JOBS = 1_000

function percentile(sorted: number[], p: number): number {
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!
}

describe('latency', () => {
  it('commit-to-start p95 is at most twice the durability trial signal p95', { timeout: 60_000 }, async () => {
    const { store } = open()
    const runner = createDurableRunner(store, { owner: 'w1', concurrency: 1, leaseMs: 30_000, pollMs: 60_000 })
    let committedAt = 0
    let started!: () => void
    const samples: number[] = []
    runner.register('k', async () => {
      samples.push(performance.now() - committedAt)
      started()
    })
    runner.start()
    for (let i = 0; i < WARMUP + JOBS; i++) {
      const entered = new Promise<void>((r) => (started = r))
      enqueue(store, 'k')
      committedAt = performance.now()
      await entered
    }
    await runner.idle()
    await runner.stop()
    const sorted = samples.slice(WARMUP).sort((x, y) => x - y)
    const [p50, p95, p99] = [50, 95, 99].map((p) => percentile(sorted, p))
    console.log(
      `commit-to-start over ${JOBS} jobs: p50 ${p50!.toFixed(3)} ms, p95 ${p95!.toFixed(3)} ms, p99 ${p99!.toFixed(3)} ms`,
    )
    expect(p95).toBeLessThanOrEqual(TRIAL_P95_MS * 2)
  })
})
