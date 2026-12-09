import { describe, expect, it } from 'vitest'
import { count, fixtures, newTask, OWNER, setup } from './test-fixtures.ts'

const fixture = fixtures()

describe('tool records', () => {
  it('appends one event for a call and one for its return, with the contract payload fields', () => {
    const { svc, db } = fixture()
    setup(svc)
    const task = svc.createTask(newTask(), OWNER, 'idem-1')
    const run = svc.createRun(task.id, 'claude-code')
    const before = count(db, 'events')
    const call = {
      call_id: '7f1c2a9e-0000-4000-8000-000000000001',
      tool: 'web.fetch',
      args: { url: 'http://fixture.invalid/secret-looking-arg' },
      decision: 'allow' as const,
      received_at: Date.UTC(2026, 0, 1, 0, 0, 0, 5),
      forwarded_at: Date.UTC(2026, 0, 1, 0, 0, 0, 7),
    }
    svc.recordToolCall(run.id, call)
    svc.recordToolCall(run.id, call)
    expect(count(db, 'events')).toBe(before + 1)
    const ret = {
      call_id: call.call_id,
      ok: true,
      error: null,
      returned_at: Date.UTC(2026, 0, 1, 0, 0, 1),
      result_bytes: 42,
    }
    svc.recordToolReturn(run.id, ret)
    svc.recordToolReturn(run.id, ret)
    expect(count(db, 'events')).toBe(before + 2)

    const view = svc.getTask(task.id)!
    const [called, returned] = view.events.slice(-2)
    expect(called).toMatchObject({ type: 'run.tool_called', run_id: run.id, actor: { kind: 'tool_gateway' } })
    expect(called!.payload).toEqual({
      call_id: `call_${call.call_id}`,
      tool: 'web.fetch',
      outward: false,
      received_at: '2026-01-01T00:00:00.005Z',
    })
    expect(returned!.payload).toEqual({
      call_id: `call_${call.call_id}`,
      ok: true,
      effect: 'none',
      forwarded_at: '2026-01-01T00:00:00.007Z',
      returned_at: '2026-01-01T00:00:01.000Z',
      result_artifact_id: null,
      error_class: null,
    })
    expect(JSON.stringify(view.events)).not.toContain('secret-looking-arg')
    expect(view.measures.tool_calls).toEqual([{ call_id: `call_${call.call_id}`, tool: 'web.fetch', overhead_ms: 2 }])
  })

  it('records a denied call as never forwarded, with a safe error class', () => {
    const { svc } = fixture()
    setup(svc)
    const task = svc.createTask(newTask(), OWNER, 'idem-1')
    const run = svc.createRun(task.id, 'claude-code')
    svc.recordToolCall(run.id, {
      call_id: 'call_d',
      tool: 'shell.exec',
      args: {},
      decision: 'deny',
      received_at: 1,
      forwarded_at: null,
    })
    svc.recordToolReturn(run.id, { call_id: 'call_d', ok: false, error: 'denied', returned_at: 2, result_bytes: 10 })
    const [called, returned] = svc.getTask(task.id)!.events.slice(-2)
    expect(called!.payload).toMatchObject({ call_id: 'call_d', outward: true })
    expect(returned!.payload).toMatchObject({
      ok: false,
      effect: 'none',
      forwarded_at: null,
      error_class: 'permission_denied',
    })
  })
})
