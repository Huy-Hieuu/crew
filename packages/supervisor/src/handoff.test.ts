import { describe, expect, it } from 'vitest'
import { harnesses, until } from './test-support.ts'

const open = harnesses()
const TASKS = 100

describe('handoff', () => {
  it('starts the sandbox under 50 ms at p95 after task.created, with the runner poll at 60 s', async () => {
    const h = open({ cap: TASKS, pollMs: 60_000 })
    const latencies: number[] = []
    for (let i = 0; i < TASKS; i++) {
      const id = h.createTask()
      await until(() => h.provider.starts.length === i + 1)
      const created = h.tasks.getTask(id)!.events.find((e) => e.type === 'task.created')!
      latencies.push(h.provider.starts[i]!.at - Date.parse(created.at))
    }
    latencies.sort((a, b) => a - b)
    const p95 = latencies[Math.ceil(TASKS * 0.95) - 1]!
    console.log(`handoff: p50 ${latencies[TASKS / 2 - 1]} ms, p95 ${p95} ms over ${TASKS} tasks`)
    expect(p95).toBeLessThan(50)
  })
})
