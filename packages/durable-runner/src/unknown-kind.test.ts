import { describe, expect, it } from 'vitest'
import { createDurableRunner } from './index.ts'
import { enqueue, stores } from './test-fixtures.ts'

const open = stores()

describe('unknown kind', () => {
  it('fails a job with no handler at once and still runs the others', async () => {
    const { store } = open()
    const runner = createDurableRunner(store, { owner: 'w1', concurrency: 1, leaseMs: 30_000, pollMs: 0 })
    const done: number[] = []
    runner.register('known', async (job) => void done.push(job.id))
    runner.start()
    const t = Date.now()
    const unknown = enqueue(store, 'mystery', t - 1)
    const known = [enqueue(store, 'known', t), enqueue(store, 'known', t)]
    await runner.idle()
    expect(done).toEqual(known)
    const [job] = store.read((r) => r.jobs.list())
    expect(job).toMatchObject({ id: unknown, attempts: 1, lease_owner: null })
    expect(job!.failed_at).not.toBeNull()
    expect(job!.last_error).toMatch(/no handler for job kind "mystery"/)
    await runner.stop()
  })
})
