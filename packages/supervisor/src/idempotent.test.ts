import { describe, expect, it } from 'vitest'
import { RUN_FINISH_JOB, TASK_START_JOB } from '@crew/task-service'
import { finishRunHandler } from './finish-run.ts'
import { startRunHandler } from './start-run.ts'
import { completeRun, harnesses, job } from './test-support.ts'

const open = harnesses()
const ctx = { signal: new AbortController().signal, extendLease() {} }

describe('idempotent', () => {
  it('gives one run, one sandbox start and one terminal event when each handler runs twice', async () => {
    const h = open({ manual: true })
    const start = startRunHandler(h.deps)
    const finish = finishRunHandler(h.deps)
    const taskId = h.createTask()

    await start(job(TASK_START_JOB, { task_id: taskId }), ctx)
    await start(job(TASK_START_JOB, { task_id: taskId }), ctx)
    const runs = h.tasks.getTask(taskId)!.runs
    expect(runs).toHaveLength(1)
    expect(h.provider.starts).toHaveLength(1)

    completeRun(h.tasks, runs[0]!.id)
    await finish(job(RUN_FINISH_JOB, { run_id: runs[0]!.id }), ctx)
    await finish(job(RUN_FINISH_JOB, { run_id: runs[0]!.id }), ctx)
    // A task.start after the end changes nothing either.
    await start(job(TASK_START_JOB, { task_id: taskId }), ctx)

    const view = h.tasks.getTask(taskId)!
    expect(view.task.state).toBe('completed')
    expect(view.runs).toHaveLength(1)
    expect(h.provider.starts).toHaveLength(1)
    const terminal = view.events.filter(
      (e) => e.type === 'task.state_changed' && ['completed', 'failed'].includes(e.payload.task.state),
    )
    expect(terminal).toHaveLength(1)
    expect(view.events.filter((e) => e.type === 'run.ended')).toHaveLength(1)
    expect(h.provider.running()).toEqual([])
  })
})
