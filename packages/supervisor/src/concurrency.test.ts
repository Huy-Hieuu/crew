import { describe, expect, it } from 'vitest'
import { checkConsistency } from '@crew/task-service'
import { completeRun, drained, harnesses, until } from './test-support.ts'

const open = harnesses()

describe('concurrency', () => {
  it('keeps at most 2 runs active with a cap of 2, and completes all 5 tasks', async () => {
    const h = open({ cap: 2, concurrency: 4 })
    let maxActive = 0
    let maxRunning = 0
    const midRunViolations: string[] = []
    h.provider.onStart = (ref) => {
      // Runs are only created by task.start, so the peak is seen at a start.
      maxActive = Math.max(maxActive, h.tasks.activeRuns().length)
      maxRunning = Math.max(maxRunning, h.provider.running().length)
      // Queued tasks waiting for a slot still have an owner: the runs that fill the cap.
      midRunViolations.push(...checkConsistency(h.store).violations.map((v) => v.kind))
      setTimeout(() => completeRun(h.tasks, ref.run_id), 20)
    }
    const ids = Array.from({ length: 5 }, () => h.createTask())
    await until(() => ids.every((id) => h.tasks.getTask(id)!.task.state === 'completed'))
    await drained(h.store)

    expect(maxActive).toBe(2)
    expect(maxRunning).toBe(2)
    expect(h.provider.starts).toHaveLength(5)
    expect(h.provider.running()).toEqual([])
    expect(midRunViolations).toEqual([])
    expect(checkConsistency(h.store)).toEqual({ ok: true, violations: [] })
  })
})
