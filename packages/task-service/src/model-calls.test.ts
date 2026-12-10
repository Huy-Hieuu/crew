import { describe, expect, it } from 'vitest'
import { checkConsistency } from './consistency.ts'
import { count, fixtures, modelCall, newTask, OWNER, setup } from './test-fixtures.ts'

const fixture = fixtures()

describe('model call records', () => {
  it('writes the row with run.model_called and run.model_returned, from which the row can be rebuilt', () => {
    const { svc, store, db } = fixture()
    setup(svc)
    const task = svc.createTask(newTask(), OWNER, 'idem-1')
    const run = svc.createRun(task.id, 'claude-code')
    const before = count(db, 'events')
    const call = modelCall(run.id)
    const id = svc.recordModelCall(call)

    expect(count(db, 'events')).toBe(before + 2)
    const [row] = store.read((r) => r.modelCalls.forRun(run.id))
    expect(row).toEqual({ ...call, id })
    const [called, returned] = svc.getTask(task.id)!.events.slice(-2)
    expect(called).toMatchObject({
      type: 'run.model_called',
      run_id: run.id,
      actor: { kind: 'model_gateway', ref: null },
      payload: {
        request_id: id,
        capability: 'chat',
        model: 'claude-sonnet-4-6',
        received_at: '2026-01-01T00:00:00.010Z',
      },
    })
    expect(returned).toMatchObject({ type: 'run.model_returned', run_id: run.id, payload: { request_id: id } })
    expect(returned!.type === 'run.model_returned' && returned!.payload.usage).toEqual({
      ...call,
      id,
      started_at: '2026-01-01T00:00:00.010Z',
      ended_at: '2026-01-01T00:00:01.000Z',
    })
    expect(checkConsistency(store)).toEqual({ ok: true, violations: [] })
  })

  it('makes the consistency check report a model_calls row written without its events', () => {
    const { svc, store, db } = fixture()
    setup(svc)
    const task = svc.createTask(newTask(), OWNER, 'idem-1')
    const run = svc.createRun(task.id, 'claude-code')
    svc.recordModelCall(modelCall(run.id))
    db.exec(`DELETE FROM events WHERE type IN ('run.model_called', 'run.model_returned')`)
    db.exec(`DELETE FROM jobs`)
    const kinds = checkConsistency(store).violations.map((v) => v.kind)
    expect(kinds).toContain('model_call_unrecorded')
  })
})
