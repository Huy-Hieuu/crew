import { describe, expect, it } from 'vitest'
import type { CommitSummary } from './index.ts'
import { openCrewStore } from './index.ts'
import { bot, event, task, tempHome } from './test-fixtures.ts'

const newHome = tempHome()

describe('transact', () => {
  it('rolls back everything and signals nothing when the function throws', () => {
    const store = openCrewStore({ home: newHome(), crewId: 'crew_a' })
    const commits: CommitSummary[] = []
    store.onCommit((c) => commits.push(c))
    expect(() =>
      store.transact((tx) => {
        tx.bots.insert(bot('crew_a'))
        tx.tasks.insert(task('crew_a'))
        tx.events.append(event('crew_a', 'e1', 'task_1'))
        tx.jobs.enqueue({ kind: 'run', payload: { task_id: 'task_1' }, run_at: 10, max_attempts: 5 })
        throw new Error('boom')
      }),
    ).toThrow('boom')
    expect(commits).toEqual([])
    store.read((r) => {
      expect(r.bots.list()).toEqual([])
      expect(r.tasks.get('task_1')).toBeNull()
      expect(r.events.lastSeq()).toBe(0)
      expect(r.jobs.list()).toEqual([])
    })
    store.close()
  })

  it('fires one listener call after commit with the sequence range and job count', () => {
    const store = openCrewStore({ home: newHome(), crewId: 'crew_a' })
    store.transact((tx) => tx.events.append(event('crew_a', 'e0')))
    const commits: CommitSummary[] = []
    let seenInside: number | null = null
    store.onCommit((c) => {
      commits.push(c)
      // The commit is visible to a new transaction when the listener runs.
      seenInside = store.read((r) => r.events.lastSeq())
    })
    const value = store.transact((tx) => {
      tx.bots.insert(bot('crew_a'))
      tx.tasks.insert(task('crew_a'))
      tx.events.append(event('crew_a', 'e1', 'task_1'))
      tx.events.append(event('crew_a', 'e0'))
      tx.events.append(event('crew_a', 'e2', 'task_1'))
      tx.jobs.enqueue({ kind: 'run', payload: {}, run_at: 50, max_attempts: 5, dedupe_key: 'd1' })
      tx.jobs.enqueue({ kind: 'run', payload: {}, run_at: 20, max_attempts: 5 })
      tx.jobs.enqueue({ kind: 'run', payload: {}, run_at: 5, max_attempts: 5, dedupe_key: 'd1' })
      expect(commits).toEqual([])
      return 'done'
    })
    expect(value).toBe('done')
    expect(commits).toEqual([{ firstSeq: 2, lastSeq: 3, jobsEnqueued: 2, nextJobAt: 20 }])
    expect(seenInside).toBe(3)

    store.transact((tx) => tx.bots.update('bot_1', { status: 'paused', updated_at: 5 }))
    expect(commits[1]).toEqual({ firstSeq: null, lastSeq: null, jobsEnqueued: 0, nextJobAt: null })
    expect(store.read((r) => r.bots.get('bot_1'))).toEqual({ ...bot('crew_a'), status: 'paused', updated_at: 5 })
    store.close()
  })

  it('round-trips JSON columns and patches', () => {
    const store = openCrewStore({ home: newHome(), crewId: 'crew_a' })
    store.transact((tx) => {
      tx.bots.insert(bot('crew_a'))
      tx.tasks.insert(task('crew_a'))
      tx.tasks.update('task_1', { state: 'completed', result: { summary: 'ok', artifact_ids: ['a1'] }, updated_at: 9 })
      tx.runs.insert({
        id: 'run_1',
        crew_id: 'crew_a',
        task_id: 'task_1',
        attempt: 1,
        incarnation: 'inc_1',
        backend: 'claude-code',
        session_ref: null,
        sandbox_ref: null,
        workspace_ref: null,
        state: 'starting',
        last_heartbeat_at: null,
        usage: { tokens: 0, models: [], cost: null },
        error_class: null,
        created_at: 1,
        ended_at: null,
      })
      tx.modelCalls.insert({
        id: 'mc_1',
        crew_id: 'crew_a',
        run_id: 'run_1',
        started_at: 1,
        ended_at: 2,
        model: 'm',
        status: 200,
        input_tokens: 1,
        output_tokens: 2,
        cache_read_tokens: 0,
        cache_write_tokens: null,
        capability: 'chat',
        provider: 'anthropic',
        cost_usd: null,
        cache_hit: true,
        offered_tools: ['mcp__crew__web_fetch'],
      })
      // A Tx exposes the read methods too.
      expect(tx.runs.forTask('task_1').map((r) => r.id)).toEqual(['run_1'])
    })
    store.read((r) => {
      expect(r.tasks.get('task_1')).toEqual({
        ...task('crew_a'),
        state: 'completed',
        result: { summary: 'ok', artifact_ids: ['a1'] },
        updated_at: 9,
      })
      expect(r.tasks.byIdempotencyKey('idem_task_1')?.id).toBe('task_1')
      expect(r.modelCalls.forRun('run_1')[0]).toMatchObject({
        cache_hit: true,
        offered_tools: ['mcp__crew__web_fetch'],
      })
    })
    expect(() => store.transact((tx) => tx.tasks.update('missing', { state: 'failed' }))).toThrow(/no row/)
    store.close()
  })

  it('pages tasks newest first', () => {
    const store = openCrewStore({ home: newHome(), crewId: 'crew_a' })
    store.transact((tx) => {
      tx.bots.insert(bot('crew_a'))
      for (const [id, at] of [
        ['t1', 1],
        ['t2', 2],
        ['t3', 2],
        ['t4', 3],
      ] as const) {
        tx.tasks.insert({ ...task('crew_a', id), created_at: at })
      }
    })
    store.read((r) => {
      expect(r.tasks.list({ limit: 2 }).map((t) => t.id)).toEqual(['t4', 't3'])
      expect(r.tasks.list({ before: 't3', limit: 2 }).map((t) => t.id)).toEqual(['t2', 't1'])
      expect(r.tasks.list({ before: 't1', limit: 2 })).toEqual([])
    })
    store.close()
  })
})
