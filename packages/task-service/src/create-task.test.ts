import { describe, expect, it } from 'vitest'
import { count, fixtures, newTask, OWNER, setup } from './test-fixtures.ts'

const fixture = fixtures()

describe('createTask', () => {
  it('commits the task, its event and its task.start job together', () => {
    const { store, svc, db } = fixture()
    setup(svc)
    const commits: { firstSeq: number | null; lastSeq: number | null; jobsEnqueued: number }[] = []
    store.onCommit((c) => commits.push(c))
    const task = svc.createTask(newTask(), OWNER, 'idem-1')

    expect(task.state).toBe('queued')
    expect(commits).toHaveLength(1)
    expect(commits[0]!.jobsEnqueued).toBe(1)
    expect(commits[0]!.firstSeq).toBe(commits[0]!.lastSeq)
    const events = svc.getTask(task.id)!.events
    expect(events.map((e) => e.type)).toEqual(['task.created'])
    expect(events[0]!.seq).toBe(commits[0]!.firstSeq)
    expect(events[0]!.trace_id).toBe(task.trace_id)
    expect(events[0]!.at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
    const jobs = store.read((r) => r.jobs.list())
    expect(jobs).toHaveLength(1)
    expect(jobs[0]).toMatchObject({
      kind: 'task.start',
      payload: { task_id: task.id },
      dedupe_key: `task.start:${task.id}`,
    })
    expect(count(db, 'tasks')).toBe(1)
  })

  it('gives one task, one event and one job for the same idempotency key twice', () => {
    const { svc, db } = fixture()
    setup(svc)
    const first = svc.createTask(newTask(), OWNER, 'idem-1')
    const before = count(db, 'events')
    const second = svc.createTask(newTask(), OWNER, 'idem-1')

    expect(second).toEqual(first)
    expect(count(db, 'tasks')).toBe(1)
    expect(count(db, 'events')).toBe(before)
    expect(count(db, 'jobs')).toBe(1)
  })

  it('makes ensureCrew and ensureBot idempotent', () => {
    const { svc, db } = fixture()
    setup(svc)
    const before = count(db, 'events')
    setup(svc)
    expect(before).toBe(2)
    expect(count(db, 'events')).toBe(2)
  })
})
