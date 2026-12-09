import { describe, expect, it } from 'vitest'
import type { SandboxProvider } from '@crew/contracts'
import type { TaskService } from '@crew/task-service'
import { checkConsistency } from '@crew/task-service'
import { completeRun, drained, harnesses, until } from './test-support.ts'
import type { FakeProvider } from './test-support.ts'

const open = harnesses()

// The steps of task.start, each followed by a crash on the first attempt.
const STEPS = ['load', 'createRun', 'ensureVolume', 'writeFiles', 'startSandbox', 'recordSandbox'] as const
type Step = (typeof STEPS)[number]

function crasher(step: Step): (at: Step) => void {
  let armed = true
  return (at) => {
    if (!armed || at !== step) return
    armed = false
    throw new Error(`injected crash after ${at}`)
  }
}

function crashingTasks(svc: TaskService, crash: (at: Step) => void): TaskService {
  return {
    ...svc,
    getTask(id) {
      const view = svc.getTask(id)
      crash('load')
      return view
    },
    createRun(taskId, backend) {
      const run = svc.createRun(taskId, backend)
      crash('createRun')
      return run
    },
    // The handler reads the run back right after writing its files.
    getRun(id) {
      const run = svc.getRun(id)
      crash('writeFiles')
      return run
    },
    setRunSandbox(runId, ref) {
      crash('startSandbox')
      svc.setRunSandbox(runId, ref)
      crash('recordSandbox')
    },
  }
}

function crashingProvider(p: FakeProvider, crash: (at: Step) => void): SandboxProvider {
  return {
    async ensureVolume(botId) {
      const v = await p.ensureVolume(botId)
      crash('ensureVolume')
      return v
    },
    start: (spec) => p.start(spec),
    status: (ref) => p.status(ref),
    stop: (ref) => p.stop(ref),
    list: (crewId) => p.list(crewId),
  }
}

describe('crash', () => {
  for (const step of STEPS) {
    it(`ends with exactly one sandbox for the run after a crash after ${step}`, async () => {
      const crash = crasher(step)
      const h = open({ tasks: (svc) => crashingTasks(svc, crash), provider: (p) => crashingProvider(p, crash) })
      const taskId = h.createTask()
      await until(() => h.tasks.getTask(taskId)!.runs[0]?.sandbox_ref != null)
      await drained(h.store)

      const runs = h.tasks.getTask(taskId)!.runs
      expect(runs).toHaveLength(1)
      expect(h.provider.startsFor(runs[0]!.id)).toHaveLength(1)
      expect(h.provider.running().map((r) => r.id)).toEqual([runs[0]!.sandbox_ref])

      completeRun(h.tasks, runs[0]!.id)
      await until(() => h.tasks.getTask(taskId)!.task.state === 'completed')
      await drained(h.store)
      expect(h.provider.starts).toHaveLength(1)
      expect(h.provider.running()).toEqual([])
      expect(checkConsistency(h.store)).toEqual({ ok: true, violations: [] })
    })
  }
})
