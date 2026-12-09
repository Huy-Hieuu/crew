import { describe, expect, it } from 'vitest'
import type { TaskState } from './generated/contracts.ts'
import { canTransition, isTerminal, TASK_TRANSITIONS } from './task-lifecycle.ts'

// Figure 5 of design 5.2, edge by edge.
const DESIGN_EDGES: [TaskState, TaskState][] = [
  ['queued', 'running'],
  ['queued', 'rejected'],
  ['running', 'waiting'],
  ['waiting', 'running'],
  ['running', 'completed'],
  ['running', 'failed'],
  ['waiting', 'failed'],
  ['queued', 'canceled'],
  ['running', 'canceled'],
  ['waiting', 'canceled'],
]
const TERMINAL: TaskState[] = ['completed', 'failed', 'canceled', 'rejected']
const ALL: TaskState[] = ['queued', 'running', 'waiting', 'completed', 'failed', 'canceled', 'rejected']

describe('task lifecycle', () => {
  it('has exactly the states of design 5.2', () => {
    expect(Object.keys(TASK_TRANSITIONS).sort()).toEqual([...ALL].sort())
  })

  it('equals the design 5.2 graph edge by edge', () => {
    const edges = Object.entries(TASK_TRANSITIONS).flatMap(([from, tos]) => tos.map((to) => `${from}->${to}`))
    expect(edges.sort()).toEqual(DESIGN_EDGES.map(([from, to]) => `${from}->${to}`).sort())
    for (const from of ALL) {
      for (const to of ALL) {
        expect(canTransition(from, to)).toBe(DESIGN_EDGES.some(([f, t]) => f === from && t === to))
      }
    }
  })

  it('has no edge leaving a terminal state', () => {
    for (const state of ALL) expect(isTerminal(state)).toBe(TERMINAL.includes(state))
    for (const state of TERMINAL) expect(TASK_TRANSITIONS[state]).toEqual([])
  })
})
