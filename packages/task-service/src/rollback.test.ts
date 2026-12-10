import type { CrewStore } from '@crew/storage'
import { describe, expect, it } from 'vitest'
import type { TaskService } from './service.ts'
import { dump, fixtures, fullReport, modelCall, newTask, OWNER, setup, SUPERVISOR } from './test-fixtures.ts'

const fixture = fixtures()

// A store whose transactions fail after the method's work is done, just before commit.
function failing(arm: { on: boolean }) {
  return (store: CrewStore): CrewStore => ({
    ...store,
    crewId: store.crewId,
    artifacts: store.artifacts,
    transact: <T>(fn: (tx: Parameters<Parameters<CrewStore['transact']>[0]>[0]) => T): T =>
      store.transact((tx) => {
        const value = fn(tx)
        if (arm.on) throw new Error('injected failure')
        return value
      }),
    read: (fn) => store.read(fn),
    onCommit: (l) => store.onCommit(l),
    close: () => store.close(),
  })
}

const METHODS: Record<
  string,
  (svc: TaskService, ids: { taskId: string; runId: string; incarnation: string }) => unknown
> = {
  ensureCrew: (svc) => svc.ensureCrew({ id: 'crew_1', name: 'Crew', owner: 'owner_local', concurrency_cap: 1 }),
  ensureBot: (svc) =>
    svc.ensureBot({
      id: 'bot_2',
      role: 'agent',
      name: 'Other',
      mission: 'm',
      backend: 'claude-code',
      model: 'claude-sonnet',
      permission_profile: { tools: [] },
      volume_ref: 'vol_bot_2',
      created_by: 'owner_local',
    }),
  createTask: (svc) => svc.createTask(newTask(), OWNER, 'idem-new'),
  transitionTask: (svc, { taskId }) => svc.transitionTask(taskId, 'canceled', {}, SUPERVISOR),
  createRun: (svc, { taskId }) => svc.createRun(taskId, 'claude-code'),
  setRunSandbox: (svc, { runId }) => svc.setRunSandbox(runId, 'sandbox-9'),
  endRun: (svc, { runId }) => svc.endRun(runId, { errorClass: 'sandbox_failed' }, SUPERVISOR),
  acceptRunReport: (svc, { runId, incarnation }) => svc.acceptRunReport(runId, fullReport(incarnation)),
  heartbeat: (svc, { runId, incarnation }) => svc.acceptRunReport(runId, { incarnation, events: [] }),
  recordToolCall: (svc, { runId }) =>
    svc.recordToolCall(runId, {
      call_id: 'call_9',
      tool: 'web.fetch',
      args: {},
      decision: 'allow',
      received_at: 1,
      forwarded_at: 2,
    }),
  recordToolReturn: (svc, { runId }) =>
    svc.recordToolReturn(runId, { call_id: 'call_1', ok: true, error: null, returned_at: 3, result_bytes: 1 }),
  recordModelCall: (svc, { runId }) => svc.recordModelCall(modelCall(runId)),
  storeArtifact: (svc, { taskId, runId }) =>
    svc.storeArtifact({
      taskId,
      runId,
      name: 'a.md',
      mediaType: 'text/markdown',
      bytes: new Uint8Array([1, 2]),
      trust: 'own',
    }),
}

describe('rollback', () => {
  for (const [name, call] of Object.entries(METHODS)) {
    it(`${name} leaves no partial write when it fails inside its transaction`, () => {
      const arm = { on: false }
      const { svc, db } = fixture({ store: failing(arm) })
      // A crew with nothing in it yet, so ensureCrew has work to do.
      if (name !== 'ensureCrew') setup(svc)
      let ids = { taskId: '', runId: '', incarnation: '' }
      if (name !== 'ensureCrew' && name !== 'ensureBot' && name !== 'createTask') {
        const task = svc.createTask(newTask(), OWNER, 'idem-1')
        ids = { taskId: task.id, runId: '', incarnation: '' }
        if (name !== 'createRun' && name !== 'transitionTask') {
          const run = svc.createRun(task.id, 'claude-code')
          ids = { taskId: task.id, runId: run.id, incarnation: run.incarnation }
          svc.recordToolCall(run.id, {
            call_id: 'call_1',
            tool: 'web.fetch',
            args: {},
            decision: 'allow',
            received_at: 1,
            forwarded_at: 2,
          })
        }
      }
      const before = dump(db)
      arm.on = true
      expect(() => call(svc, ids)).toThrow('injected failure')
      expect(dump(db)).toBe(before)
    })
  }
})
