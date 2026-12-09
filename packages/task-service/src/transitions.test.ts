import type { TaskState } from '@crew/contracts'
import { describe, expect, it } from 'vitest'
import type { TaskService } from './service.ts'
import type { TransitionDetail } from './shared.ts'
import { count, fixtures, newTask, OWNER, setup, SUPERVISOR } from './test-fixtures.ts'

const fixture = fixtures()

// The edges of design 5.2, written out here so the test does not read the graph it checks.
const EDGES: Record<TaskState, TaskState[]> = {
  queued: ['running', 'rejected', 'canceled'],
  running: ['waiting', 'completed', 'failed', 'canceled'],
  waiting: ['running', 'failed', 'canceled'],
  completed: [],
  failed: [],
  canceled: [],
  rejected: [],
}
const STATES = Object.keys(EDGES) as TaskState[]
const TERMINAL = STATES.filter((s) => EDGES[s].length === 0)

// How to reach each state from queued.
const PATH: Record<TaskState, TaskState[]> = {
  queued: [],
  running: ['running'],
  waiting: ['running', 'waiting'],
  completed: ['running', 'completed'],
  failed: ['running', 'failed'],
  canceled: ['canceled'],
  rejected: ['rejected'],
}

function detail(to: TaskState): TransitionDetail {
  if (to === 'waiting') return { waitingOn: 'timer' }
  if (to === 'failed') return { outcome: 'stalled' }
  if (to === 'completed') return { result: { summary: 'Done.', artifact_ids: [] } }
  return {}
}

function taskIn(svc: TaskService, state: TaskState, key: string): string {
  const task = svc.createTask(newTask(), OWNER, key)
  for (const to of PATH[state]) svc.transitionTask(task.id, to, detail(to), SUPERVISOR)
  return task.id
}

describe('transitionTask', () => {
  it('allows every edge of design 5.2, refuses every other edge, and appends one event per change', () => {
    const { svc, db } = fixture()
    setup(svc)
    let checked = 0
    for (const from of STATES) {
      for (const to of STATES) {
        const id = taskIn(svc, from, `${from}-${to}`)
        const before = count(db, 'events')
        if (EDGES[from].includes(to)) {
          const task = svc.transitionTask(id, to, detail(to), SUPERVISOR)
          expect(task.state).toBe(to)
          expect(count(db, 'events')).toBe(before + 1)
          const last = svc.getTask(id)!.events.at(-1)!
          expect(last).toMatchObject({ type: 'task.state_changed', payload: { from, task: { state: to } } })
        } else {
          expect(() => svc.transitionTask(id, to, detail(to), SUPERVISOR)).toThrow()
          expect(count(db, 'events')).toBe(before)
          expect(svc.getTask(id)!.task.state).toBe(from)
        }
        checked++
      }
    }
    expect(checked).toBe(49)
  })

  it('refuses every change to a terminal task', () => {
    const { svc, db } = fixture()
    setup(svc)
    for (const state of TERMINAL) {
      const id = taskIn(svc, state, `terminal-${state}`)
      const before = count(db, 'events')
      for (const to of STATES) expect(() => svc.transitionTask(id, to, detail(to), SUPERVISOR)).toThrow(/cannot change/)
      expect(count(db, 'events')).toBe(before)
    }
  })

  it('requires exactly the field the target state carries', () => {
    const { svc } = fixture()
    setup(svc)
    const id = taskIn(svc, 'running', 'fields')
    expect(() => svc.transitionTask(id, 'failed', {}, SUPERVISOR)).toThrow(/needs outcome/)
    expect(() => svc.transitionTask(id, 'completed', {}, SUPERVISOR)).toThrow(/needs result/)
    expect(() => svc.transitionTask(id, 'canceled', { outcome: 'stalled' }, SUPERVISOR)).toThrow(/only for failed/)
    const failed = svc.transitionTask(id, 'failed', { outcome: 'budget' }, SUPERVISOR)
    expect(failed).toMatchObject({ state: 'failed', outcome: 'budget', result: null, waiting_on: null })
  })
})
