import { describe, expect, it } from 'vitest'
import type { ApiError, Task, TaskView } from '@crew/contracts'
import { issueRunToken } from '@crew/run-token'
import { completed, started, testServers, until } from './test-support.ts'
import type { TestServer } from './test-support.ts'

const start = testServers()

async function startedRun(t: TestServer) {
  const task = (await (await t.createTask()).json()) as Task
  await until(() => t.provider.started.length === 1)
  return { task, sandbox: t.provider.started[0]! }
}

async function errorCode(res: Response): Promise<string> {
  return ((await res.json()) as ApiError).error.code
}

describe('POST /runs/{run}/events', () => {
  it('refuses a missing token, another run, a model token and a stale incarnation', async () => {
    const t = await start()
    const { sandbox } = await startedRun(t)
    const runId = sandbox.ref.run_id
    const incarnation = sandbox.runSpec.incarnation
    const body = { incarnation, events: [{ local_seq: 1, event: started(sandbox) }] }
    const token = (claims: { run_id?: string; incarnation?: string; aud?: 'model' | 'sandbox' }) =>
      issueRunToken(t.server.tokenSecret, {
        crew_id: 'crew_local',
        run_id: runId,
        incarnation,
        aud: 'sandbox',
        exp: Date.now() + 60_000,
        ...claims,
      })

    const missing = await t.report(runId, body)
    expect(missing.status).toBe(401)
    expect(await errorCode(missing)).toBe('unauthorized')

    const otherRun = await t.report(runId, body, token({ run_id: 'run_other' }))
    expect(otherRun.status).toBe(403)
    expect(await errorCode(otherRun)).toBe('forbidden')

    const model = await t.report(runId, body, sandbox.modelToken)
    expect(model.status).toBe(401)
    expect(await errorCode(model)).toBe('unauthorized')

    const stale = await t.report(runId, { ...body, incarnation: 'inc_stale' }, token({ incarnation: 'inc_stale' }))
    expect(stale.status).toBe(409)
    expect(await errorCode(stale)).toBe('stale_incarnation')

    // None of the refused reports wrote anything.
    const view = t.server.tasks.getTask(sandbox.runSpec.task_id)!
    expect(view.runs[0]!.state).toBe('starting')
    expect(view.events.some((e) => e.type === 'run.started')).toBe(false)
  })

  it('accepts a good report, acknowledges its repeat, and answers 410 once the run has ended', async () => {
    const t = await start()
    const { task, sandbox } = await startedRun(t)
    const runId = sandbox.ref.run_id
    const incarnation = sandbox.runSpec.incarnation
    const batch = {
      incarnation,
      events: [
        { local_seq: 1, event: started(sandbox) },
        { local_seq: 2, event: completed() },
      ],
    }
    const good = await t.report(runId, batch, sandbox.runToken)
    expect(good.status).toBe(200)
    expect(await good.json()).toEqual({ accepted: 2, duplicates: 0 })

    await until(async () => ((await (await t.api(`/tasks/${task.id}`)).json()) as TaskView).task.state === 'completed')
    expect(t.provider.stopped).toEqual([sandbox.ref.id])

    const repeat = await t.report(runId, batch, sandbox.runToken)
    expect(repeat.status).toBe(200)
    expect(await repeat.json()).toEqual({ accepted: 0, duplicates: 2 })

    const late = await t.report(
      runId,
      { incarnation, events: [{ local_seq: 3, event: { type: 'output', text: 'late' } }] },
      sandbox.runToken,
    )
    expect(late.status).toBe(410)
    expect(await errorCode(late)).toBe('gone')
  })

  it('answers 400 for a report that fails the schema', async () => {
    const t = await start()
    const { sandbox } = await startedRun(t)
    const res = await t.report(sandbox.ref.run_id, { incarnation: 1, events: [] }, sandbox.runToken)
    expect(res.status).toBe(400)
    expect(await errorCode(res)).toBe('bad_request')
  })
})
