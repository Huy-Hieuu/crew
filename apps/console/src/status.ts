import { botActivity, childTasks, rootTask, taskActivity, type Activity } from './crew/reducer'
import type { Bot, CrewEvent, CrewState, PeerCrew, Task } from './crew/types'
import { activityLabel } from './theme'

// What each station shows, in words. The scene and the HUD share these so they never disagree.

export interface Status {
  activity: Activity
  text: string
}

export function botStatus(crew: CrewState, bot: Bot): Status {
  const { activity, task, run } = botActivity(crew, bot)
  if (bot.role === 'chief') {
    const root = rootTask(crew)
    const reviewing =
      root && childTasks(crew, root.id).some((task) => task.state === 'completed' || task.state === 'failed')
    if (activity === 'running') return { activity, text: reviewing ? 'reviewing' : 'planning' }
    if (activity === 'completed') return { activity, text: 'goal done' }
    return { activity, text: root ? 'supervising' : 'standing by' }
  }
  if (activity === 'running' && bot.workflow && run?.step != null) {
    return { activity, text: `step ${run.step + 1} of ${bot.workflow.steps.length}` }
  }
  if (activity === 'recovering') return { activity, text: `recovering, attempt ${run?.attempt ?? 2}` }
  if (activity === 'failed' && task?.state === 'running') return { activity, text: 'run lost' }
  return { activity, text: activityLabel[activity] }
}

/** The Crew Gateway is the only door between Crews. Its status follows the latest delegated task. */
export function gatewayStatus(crew: CrewState): Status {
  const task = crew.tasks.findLast((candidate) => candidate.peerId !== null)
  if (!task || task.state === 'queued') return { activity: 'idle', text: 'door closed' }
  const peer = crew.peers.find((candidate) => candidate.id === task.peerId)
  if (task.state === 'waiting' && task.waitingOn === 'owner_approval')
    return { activity: 'waiting', text: 'needs your approval' }
  if (task.state === 'waiting' && task.waitingOn === 'peer')
    return { activity: 'running', text: `sent to ${peer?.name ?? 'peer'}` }
  if (task.state === 'failed') return { activity: 'failed', text: task.outcome === 'denied' ? 'not sent' : 'failed' }
  if (task.state === 'completed') return { activity: 'completed', text: 'result received' }
  // Running: the door opens only once the owner approved this task or it has already gone out. Until then the Gateway is still checking.
  const cleared =
    crew.approvals.some((approval) => approval.taskId === task.id && approval.state === 'approved') ||
    crew.peerTasks.some((peerTask) => peerTask.taskId === task.id)
  return cleared ? { activity: 'running', text: 'door open' } : { activity: 'queued', text: 'checking the grant' }
}

/** What the paired Crew reports over A2A. How it decides inside is not shown to a peer. */
export function peerStatus(crew: CrewState, peer: PeerCrew): Status {
  const task = crew.peerTasks.findLast((candidate) => candidate.peerId === peer.id)
  if (!task) return { activity: 'idle', text: 'standing by' }
  return task.state === 'working'
    ? { activity: 'running', text: 'working' }
    : { activity: 'completed', text: 'completed' }
}

export function taskStatus(crew: CrewState, task: Task): Status {
  const activity = taskActivity(crew, task)
  if (task.state === 'waiting' && task.waitingOn)
    return { activity, text: `waiting on ${task.waitingOn.replace('_', ' ')}` }
  if (task.state === 'failed' && task.outcome) return { activity, text: `failed, ${task.outcome}` }
  if (activity === 'failed' && task.state === 'running') return { activity, text: 'run lost' }
  return { activity, text: activityLabel[activity] }
}

export const money = (amount: number) => `$${amount.toFixed(2)}`

const clip = (text: string, length = 96) => (text.length > length ? `${text.slice(0, length - 1).trimEnd()}...` : text)

/** One event as a sentence, for the timeline and the bot panel. */
export function describeEvent(event: CrewEvent, crew: CrewState): string {
  const task = crew.tasks.find((candidate) => candidate.id === event.taskId)
  const botOf = (runId: string | null) => {
    const run = crew.runs.find((candidate) => candidate.id === runId)
    return crew.bots.find((bot) => bot.id === run?.botId)?.name ?? 'Bot'
  }
  const peerName = (peerId: string) => crew.peers.find((peer) => peer.id === peerId)?.name ?? 'peer'
  switch (event.type) {
    case 'task.created':
      return task?.parentId ? `Task created: ${event.payload.task.title}` : 'Goal stated'
    case 'task.state_changed': {
      const { to, waitingOn, outcome } = event.payload
      const detail = waitingOn ? ` on ${waitingOn.replace('_', ' ')}` : outcome ? `, ${outcome}` : ''
      return `${task?.parentId ? task.title : 'Goal'}: ${to}${detail}`
    }
    case 'task.message_sent':
      return clip(`${event.payload.from === 'owner' ? 'Owner' : 'Chief'}: ${event.payload.text}`)
    case 'run.started': {
      const { run, resumedFrom } = event.payload
      return `${botOf(run.id)} started attempt ${run.attempt}${resumedFrom ? ' on the same volume' : ''}`
    }
    case 'run.output':
      return clip(`${botOf(event.runId)}: ${event.payload.text}`)
    case 'run.tool_called':
      return clip(
        `${botOf(event.runId)} called ${event.payload.tool} (${event.payload.decision}): ${event.payload.summary}`,
      )
    case 'run.usage':
      return `${botOf(event.runId)} used ${money(event.payload.costUsd)}, ${event.payload.tokens.toLocaleString('en-US')} tokens`
    case 'run.lost':
      return `${botOf(event.runId)} lost its run. ${event.payload.reason}`
    case 'run.ended':
      return `${botOf(event.runId)} ended its run`
    case 'approval.requested':
      return `Approval requested: ${event.payload.approval.action.summary}`
    case 'approval.decided':
      return `Owner ${event.payload.state}: "${event.payload.words}"`
    case 'bot.created':
      return `Chief created ${event.payload.bot.name}, ${event.payload.bot.role === 'agent' ? 'an Agent Bot' : 'a Workflow Bot'}`
    case 'chief.turn_started':
      return 'Chief turn started'
    case 'chief.turn_ended':
      return 'Chief turn ended'
    case 'peer.task_sent':
      return `A2A task sent to ${peerName(event.payload.peerId)}: ${event.payload.service}`
    case 'peer.result_received':
      return `Result from ${peerName(event.payload.peerId)}: ${event.payload.artifacts.map((artifact) => artifact.name).join(', ')}`
  }
}
