// The Task lifecycle of design 5.2 as data, shared by the Task Service and its tests.
import type { TaskState } from './generated/contracts.ts'

export const TASK_TRANSITIONS: Readonly<Record<TaskState, readonly TaskState[]>> = Object.freeze({
  queued: Object.freeze(['running', 'rejected', 'canceled'] as const),
  running: Object.freeze(['waiting', 'completed', 'failed', 'canceled'] as const),
  waiting: Object.freeze(['running', 'failed', 'canceled'] as const),
  completed: Object.freeze([] as const),
  failed: Object.freeze([] as const),
  canceled: Object.freeze([] as const),
  rejected: Object.freeze([] as const),
})

/** A terminal state is written exactly once and never changes. */
export function isTerminal(state: TaskState): boolean {
  return TASK_TRANSITIONS[state].length === 0
}

export function canTransition(from: TaskState, to: TaskState): boolean {
  return TASK_TRANSITIONS[from].includes(to)
}
