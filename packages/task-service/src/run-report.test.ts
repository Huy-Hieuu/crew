import type { RunEventReport } from '@crew/contracts'
import { describe, expect, it } from 'vitest'
import { count, dump, fixtures, fullReport, newTask, OWNER, setup, SUPERVISOR } from './test-fixtures.ts'

const fixture = fixtures()

function started() {
  const f = fixture()
  setup(f.svc)
  const task = f.svc.createTask(newTask(), OWNER, 'idem-1')
  const run = f.svc.createRun(task.id, 'claude-code')
  return { ...f, task, run }
}

describe('acceptRunReport', () => {
  it('moves the run and the task as in the table and enqueues one run.finish', () => {
    const { svc, store, task, run } = started()
    expect(svc.acceptRunReport(run.id, fullReport(run.incarnation))).toEqual({
      status: 'accepted',
      accepted: 4,
      duplicates: 0,
    })
    const view = svc.getTask(task.id)!
    expect(view.task.state).toBe('running')
    expect(view.runs[0]).toMatchObject({ state: 'ended', error_class: null, session_ref: { session_id: 'sess-1' } })
    expect(view.runs[0]!.usage.tokens).toBe(150)
    expect(view.events.map((e) => e.type)).toEqual([
      'task.created',
      'run.created',
      'run.started',
      'task.state_changed',
      'run.output',
      'run.usage',
      'run.ended',
    ])
    expect(view.events.find((e) => e.type === 'run.ended')!.payload).toMatchObject({
      end: { kind: 'completed', result: { summary: 'Done.', artifact_ids: [] } },
    })
    const finish = store.read((r) => r.jobs.list()).filter((j) => j.kind === 'run.finish')
    expect(finish).toEqual([
      expect.objectContaining({ payload: { run_id: run.id }, dedupe_key: `run.finish:${run.id}` }),
    ])
  })

  it('adds nothing when the same batch is sent twice', () => {
    const { svc, db, run } = started()
    svc.acceptRunReport(run.id, fullReport(run.incarnation))
    const before = dump(db)
    expect(svc.acceptRunReport(run.id, fullReport(run.incarnation))).toEqual({
      status: 'accepted',
      accepted: 0,
      duplicates: 4,
    })
    expect(dump(db)).toBe(before)
  })

  it('acknowledges a duplicate prefix and accepts the new tail on a live run', () => {
    const { svc, run } = started()
    const full = fullReport(run.incarnation)
    svc.acceptRunReport(run.id, { incarnation: run.incarnation, events: full.events.slice(0, 2) })
    expect(svc.acceptRunReport(run.id, { incarnation: run.incarnation, events: full.events.slice(0, 3) })).toEqual({
      status: 'accepted',
      accepted: 1,
      duplicates: 2,
    })
  })

  it('counts a turn usage once even under a new local_seq', () => {
    const { svc, run } = started()
    const usage = fullReport(run.incarnation).events[2]!
    svc.acceptRunReport(run.id, { incarnation: run.incarnation, events: [usage] })
    svc.acceptRunReport(run.id, { incarnation: run.incarnation, events: [{ ...usage, local_seq: 9 }] })
    expect(svc.getRun(run.id)!.usage.tokens).toBe(150)
  })

  it('changes nothing for a stale incarnation', () => {
    const { svc, db, run } = started()
    const before = dump(db)
    expect(svc.acceptRunReport(run.id, fullReport('inc_stale'))).toEqual({ status: 'stale_incarnation' })
    expect(svc.acceptRunReport(run.id, { incarnation: 'inc_stale', events: [] })).toEqual({
      status: 'stale_incarnation',
    })
    expect(dump(db)).toBe(before)
  })

  it('moves only last_heartbeat_at for an empty batch', () => {
    const { svc, db, run } = started()
    const heartbeat = () => db.prepare('SELECT last_heartbeat_at AS h FROM runs').get() as { h: number }
    const runRow = () => db.prepare('SELECT * FROM runs').get() as Record<string, unknown>
    const before = { events: count(db, 'events'), jobs: count(db, 'jobs'), run: runRow(), h: heartbeat().h }
    expect(svc.acceptRunReport(run.id, { incarnation: run.incarnation, events: [] })).toEqual({
      status: 'accepted',
      accepted: 0,
      duplicates: 0,
    })
    expect(heartbeat().h).toBeGreaterThan(before.h)
    expect(count(db, 'events')).toBe(before.events)
    expect(count(db, 'jobs')).toBe(before.jobs)
    expect({ ...runRow(), last_heartbeat_at: 0 }).toEqual({ ...before.run, last_heartbeat_at: 0 })
  })

  it('answers run_ended to new work on an ended run', () => {
    const { svc, db, run } = started()
    svc.acceptRunReport(run.id, fullReport(run.incarnation))
    const before = dump(db)
    const late: RunEventReport = {
      incarnation: run.incarnation,
      events: [{ local_seq: 5, event: { type: 'output', text: 'x' } }],
    }
    expect(svc.acceptRunReport(run.id, late)).toEqual({ status: 'run_ended' })
    expect(svc.acceptRunReport(run.id, { incarnation: run.incarnation, events: [] })).toEqual({ status: 'run_ended' })
    expect(dump(db)).toBe(before)
  })

  it('refuses an approval request and a reused local_seq with other content, writing nothing', () => {
    const { svc, db, run } = started()
    svc.acceptRunReport(run.id, {
      incarnation: run.incarnation,
      events: fullReport(run.incarnation).events.slice(0, 2),
    })
    const before = dump(db)
    const approval: RunEventReport = {
      incarnation: run.incarnation,
      events: [
        { local_seq: 3, event: { type: 'output', text: 'x' } },
        {
          local_seq: 4,
          event: { type: 'approval_request', action: { call_id: 'call_1', tool: 'web.fetch', outward: false } },
        },
      ],
    }
    expect(() => svc.acceptRunReport(run.id, approval)).toThrow(/approval/)
    const reused: RunEventReport = {
      incarnation: run.incarnation,
      events: [{ local_seq: 2, event: { type: 'output', text: 'other' } }],
    }
    expect(() => svc.acceptRunReport(run.id, reused)).toThrow(/already used/)
    expect(dump(db)).toBe(before)
  })

  it('ends a run from the server side once, with one run.finish', () => {
    const { svc, store, task, run } = started()
    svc.endRun(run.id, { errorClass: 'sandbox_failed' }, SUPERVISOR)
    svc.endRun(run.id, { errorClass: 'sandbox_failed' }, SUPERVISOR)
    const view = svc.getTask(task.id)!
    expect(view.runs[0]).toMatchObject({ state: 'ended', error_class: 'sandbox_failed' })
    expect(view.events.filter((e) => e.type === 'run.ended')).toHaveLength(1)
    expect(store.read((r) => r.jobs.list()).filter((j) => j.kind === 'run.finish')).toHaveLength(1)
    expect(svc.activeRuns()).toEqual([])
  })
})
