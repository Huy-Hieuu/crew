import type { Bot, CrewEvent, CrewState, Run, Task, TaskState } from './types'

const TERMINAL: readonly TaskState[] = ['completed', 'failed', 'canceled', 'rejected']

export const isTerminal = (state: TaskState) => TERMINAL.includes(state)

const patch = <T extends { id: string }>(rows: T[], id: string | null, change: (row: T) => T): T[] =>
  rows.map((row) => (row.id === id ? change(row) : row))

/** Folds one event onto the state. Pure, so any state can be rebuilt from a snapshot and its events. */
export function applyEvent(state: CrewState, event: CrewEvent): CrewState {
  // A reader may see an event twice after a reconnect. Applying it once keeps the fold idempotent.
  if (event.seq <= state.lastSeq) return state
  const next = { ...state, lastSeq: event.seq }

  switch (event.type) {
    case 'task.created':
      return { ...next, tasks: [...state.tasks, event.payload.task] }

    case 'task.state_changed': {
      const { to, waitingOn, outcome, result, artifacts } = event.payload
      const current = state.tasks.find((task) => task.id === event.taskId)
      // A terminal state is written exactly once and never changes.
      if (!current || isTerminal(current.state)) return next
      return {
        ...next,
        tasks: patch(state.tasks, event.taskId, (task) => ({
          ...task,
          state: to,
          waitingOn: to === 'waiting' ? (waitingOn ?? null) : null,
          outcome: outcome ?? task.outcome,
          result: result ?? task.result,
        })),
        artifacts: artifacts ? [...state.artifacts, ...artifacts] : state.artifacts,
      }
    }

    case 'task.message_sent':
      return { ...next, messages: [...state.messages, { seq: event.seq, ...event.payload }] }

    case 'run.started':
      return { ...next, runs: [...state.runs, event.payload.run] }

    case 'run.output':
      return {
        ...next,
        runs: patch(state.runs, event.runId, (run) => ({
          ...run,
          state: 'running',
          step: event.payload.step ?? run.step,
        })),
      }

    case 'run.tool_called':
      return { ...next, runs: patch(state.runs, event.runId, (run) => ({ ...run, state: 'running' })) }

    case 'run.usage':
      return {
        ...next,
        runs: patch(state.runs, event.runId, (run) => ({
          ...run,
          usage: {
            costUsd: run.usage.costUsd + event.payload.costUsd,
            tokens: run.usage.tokens + event.payload.tokens,
          },
        })),
      }

    case 'run.lost':
      return {
        ...next,
        runs: patch(state.runs, event.runId, (run) => ({ ...run, state: 'ended', errorClass: 'interrupted' })),
      }

    case 'run.ended':
      return {
        ...next,
        runs: patch(state.runs, event.runId, (run) => ({
          ...run,
          state: 'ended',
          errorClass: event.payload.errorClass,
        })),
      }

    case 'approval.requested':
      return { ...next, approvals: [...state.approvals, event.payload.approval] }

    case 'approval.decided': {
      const { approvalId, state: decided, words, scope } = event.payload
      return {
        ...next,
        approvals: patch(state.approvals, approvalId, (approval) =>
          // Only a pending approval can be decided, and only once.
          approval.state === 'pending' ? { ...approval, state: decided, words, scope, decidedBy: 'owner' } : approval,
        ),
      }
    }

    case 'bot.created':
      return { ...next, bots: [...state.bots, event.payload.bot] }

    case 'chief.turn_started':
      return { ...next, chiefTurnActive: true }

    case 'chief.turn_ended':
      return { ...next, chiefTurnActive: false }

    case 'peer.task_sent': {
      const { peerId, remoteTaskId, service } = event.payload
      if (!event.taskId) return next
      return {
        ...next,
        peerTasks: [
          ...state.peerTasks,
          { peerId, taskId: event.taskId, remoteTaskId, service, state: 'working', costUsd: 0 },
        ],
      }
    }

    case 'peer.result_received': {
      const { remoteTaskId, costUsd, artifacts } = event.payload
      return {
        ...next,
        peerTasks: state.peerTasks.map((peerTask) =>
          peerTask.remoteTaskId === remoteTaskId ? { ...peerTask, state: 'completed', costUsd } : peerTask,
        ),
        artifacts: [...state.artifacts, ...artifacts],
      }
    }
  }
}

export const foldEvents = (state: CrewState, events: readonly CrewEvent[]) => events.reduce(applyEvent, state)

// --- Views over the state. Every screen is a query over the same rows. ---

/** What a bot is visibly doing. `recovering` is a new attempt starting after a lost run. */
export type Activity = 'idle' | 'queued' | 'running' | 'waiting' | 'completed' | 'failed' | 'recovering'

export interface BotActivity {
  activity: Activity
  task: Task | null
  run: Run | null
}

const latestRun = (state: CrewState, taskId: string) => state.runs.findLast((run) => run.taskId === taskId) ?? null

export function taskActivity(state: CrewState, task: Task): Activity {
  if (task.state !== 'running') {
    return task.state === 'canceled' || task.state === 'rejected' ? 'failed' : task.state
  }
  const run = latestRun(state, task.id)
  if (run?.state === 'ended' && run.errorClass) return 'failed'
  if (run && run.attempt > 1 && run.state === 'starting') return 'recovering'
  return 'running'
}

export function botActivity(state: CrewState, bot: Bot): BotActivity {
  if (bot.role === 'chief') {
    const root = state.tasks.findLast((task) => task.parentId === null) ?? null
    const activity: Activity = state.chiefTurnActive ? 'running' : root?.state === 'completed' ? 'completed' : 'idle'
    return { activity, task: root, run: null }
  }
  const mine = state.tasks.filter((task) => task.assigneeBotId === bot.id)
  const task = mine.find((candidate) => !isTerminal(candidate.state)) ?? mine.at(-1) ?? null
  if (!task) return { activity: 'idle', task: null, run: null }
  return { activity: taskActivity(state, task), task, run: latestRun(state, task.id) }
}

export const rootTask = (state: CrewState) => state.tasks.findLast((task) => task.parentId === null) ?? null

export const childTasks = (state: CrewState, parentId: string) =>
  state.tasks.filter((task) => task.parentId === parentId)

export const taskCost = (state: CrewState, taskId: string) =>
  state.runs.filter((run) => run.taskId === taskId).reduce((sum, run) => sum + run.usage.costUsd, 0) +
  state.peerTasks.filter((peerTask) => peerTask.taskId === taskId).reduce((sum, peerTask) => sum + peerTask.costUsd, 0)

export const totalSpend = (state: CrewState) =>
  state.runs.reduce((sum, run) => sum + run.usage.costUsd, 0) +
  state.peerTasks.reduce((sum, peerTask) => sum + peerTask.costUsd, 0)

export const pendingApprovals = (state: CrewState) =>
  state.approvals.filter((approval) => approval.state === 'pending')
