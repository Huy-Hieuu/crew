// Pure folds of Crew API answers and events into what the task page shows. Wire types keep their snake_case fields.
import type { Artifact, Event, Run, Task, TaskMeasures, TaskState } from '@crew/contracts'
import type { Activity } from '../crew/reducer'
import type { Status } from '../status'

// --- One task's timeline ---

export type RowKind = 'state' | 'tool' | 'run' | 'model' | 'usage' | 'output' | 'artifact' | 'other'

export interface ToolCallInfo {
  call_id: string
  tool: string
  outward: boolean
  /** Tool Gateway overhead from the task's measures; null until the call was forwarded and returned. */
  overhead_ms: number | null
  /** Null until the call returned. */
  ok: boolean | null
}

export interface TimelineRow {
  seq: number
  at: string
  type: string
  actor: string
  /** The actor's own id, when the event names one. */
  actor_ref: string | null
  kind: RowKind
  summary: string
  /** The task's state after a state change. */
  state?: TaskState
  from?: TaskState
  tool?: ToolCallInfo
  artifact_id?: string
}

export interface UsageSummary {
  tokens: number
  input_tokens: number
  output_tokens: number
  /** Null while no usage report carried a cost. */
  cost: number | null
  model_calls: number
  tool_calls: number
}

export interface Timeline {
  rows: TimelineRow[]
  usage: UsageSummary
  artifacts: Artifact[]
  handoff_ms: number | null
  last_seq: number
}

export interface TimelineInput {
  events: readonly Event[]
  measures?: TaskMeasures | null
  artifacts?: readonly Artifact[]
  /** Bot names by id, for the actor and the assignee. */
  bots?: ReadonlyMap<string, string>
}

const ACTOR: Record<Event['actor']['kind'], string> = {
  owner: 'Owner',
  supervisor: 'Supervisor',
  agent_runner: 'Agent Runner',
  tool_gateway: 'Tool Gateway',
  model_gateway: 'Model Gateway',
  system: 'System',
}

const clip = (text: string, length = 320) => (text.length > length ? `${text.slice(0, length - 1).trimEnd()}...` : text)

const words = (value: string) => value.replaceAll('_', ' ')

export const formatTokens = (tokens: number) => tokens.toLocaleString('en-US')

export const formatCost = (cost: number) => `$${cost < 0.01 && cost > 0 ? cost.toFixed(4) : cost.toFixed(2)}`

export function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / 1024 / 1024).toFixed(1)} MB`
}

/** A duration as people read it: 640 ms, 4.2 s, 3 min 5 s. */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`
  const minutes = Math.floor(ms / 60_000)
  const seconds = Math.round((ms % 60_000) / 1000)
  return seconds === 0 ? `${minutes} min` : `${minutes} min ${seconds} s`
}

/** A task state in words, with what it waits on or how it ended. */
export function stateText(task: Pick<Task, 'state' | 'waiting_on' | 'outcome'>): string {
  if (task.state === 'waiting' && task.waiting_on) return `waiting on ${words(task.waiting_on)}`
  if (task.state === 'failed' && task.outcome) return `failed, ${words(task.outcome)}`
  return task.state
}

/** Events in seq order, each seq once. */
export function orderEvents(events: Iterable<Event>): Event[] {
  const bySeq = new Map<number, Event>()
  for (const event of events) if (!bySeq.has(event.seq)) bySeq.set(event.seq, event)
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq)
}

/**
 * Hand-off time from events alone: the first model call of the task's runs minus its creation.
 * The server's measure uses the Model Gateway's arrival time, which `run.model_called` carries as `received_at`.
 */
export function handoffFromEvents(events: readonly Event[]): number | null {
  let created: number | null = null
  let firstCall: number | null = null
  for (const event of events) {
    if (event.type === 'task.created') created = Date.parse(event.at)
    else if (event.type === 'run.model_called') {
      const at = Date.parse(event.payload.received_at)
      if (firstCall === null || at < firstCall) firstCall = at
    }
  }
  return created === null || firstCall === null ? null : firstCall - created
}

/** Folds one task's events, in any order and with repeats, into the rows of its timeline. */
export function buildTimeline(input: TimelineInput): Timeline {
  const events = orderEvents(input.events)
  const bots = input.bots ?? new Map<string, string>()
  const botName = (id: string) => bots.get(id) ?? id

  // Overhead comes from the measures; a call measured after the view was read is timed from its own two events.
  const overhead = new Map<string, number>()
  for (const call of input.measures?.tool_calls ?? []) overhead.set(call.call_id, call.overhead_ms)
  const tools = new Map<string, ToolCallInfo & { received_at: string }>()
  for (const event of events) {
    if (event.type === 'run.tool_called') {
      tools.set(event.payload.call_id, {
        call_id: event.payload.call_id,
        tool: event.payload.tool,
        outward: event.payload.outward,
        overhead_ms: overhead.get(event.payload.call_id) ?? null,
        ok: null,
        received_at: event.payload.received_at,
      })
    } else if (event.type === 'run.tool_returned') {
      const call = tools.get(event.payload.call_id)
      if (!call) continue
      call.ok = event.payload.ok
      if (call.overhead_ms === null && event.payload.forwarded_at !== null) {
        call.overhead_ms = Date.parse(event.payload.forwarded_at) - Date.parse(call.received_at)
      }
    }
  }
  const toolInfo = (callId: string): ToolCallInfo | undefined => {
    const call = tools.get(callId)
    if (!call) return undefined
    const { call_id, tool, outward, overhead_ms, ok } = call
    return { call_id, tool, outward, overhead_ms, ok }
  }

  const usage: UsageSummary = {
    tokens: 0,
    input_tokens: 0,
    output_tokens: 0,
    cost: null,
    model_calls: 0,
    tool_calls: 0,
  }
  const artifacts = new Map<string, Artifact>()
  for (const artifact of input.artifacts ?? []) artifacts.set(artifact.id, artifact)

  const rows = events.map((event): TimelineRow => {
    const row: TimelineRow = {
      seq: event.seq,
      at: event.at,
      type: event.type,
      actor: ACTOR[event.actor.kind] ?? event.actor.kind,
      actor_ref: event.actor.ref === null ? null : botName(event.actor.ref),
      kind: 'other',
      summary: words(event.type),
    }
    switch (event.type) {
      case 'task.created': {
        const { task } = event.payload
        return {
          ...row,
          kind: 'state',
          state: 'queued',
          summary: `Created, assigned to ${botName(task.assignee_bot_id)}`,
        }
      }
      case 'task.state_changed': {
        const { from, task } = event.payload
        return { ...row, kind: 'state', from, state: task.state, summary: `${from} to ${stateText(task)}` }
      }
      case 'run.created':
        return {
          ...row,
          kind: 'run',
          summary: `Attempt ${event.payload.run.attempt} created on ${event.payload.run.backend}`,
        }
      case 'run.sandbox_assigned':
        return { ...row, kind: 'run', summary: `Sandbox assigned to attempt ${event.payload.run.attempt}` }
      case 'run.started':
        return { ...row, kind: 'run', summary: `Attempt ${event.payload.run.attempt} started` }
      case 'run.suspended':
        return { ...row, kind: 'run', summary: `Attempt ${event.payload.run.attempt} suspended` }
      case 'run.lost': {
        const { run } = event.payload
        return {
          ...row,
          kind: 'run',
          summary: `Attempt ${run.attempt} lost${run.error_class ? `, ${words(run.error_class)}` : ''}`,
        }
      }
      case 'run.ended': {
        const { end, run } = event.payload
        const summary =
          end.kind === 'completed'
            ? `Attempt ${run.attempt} completed: ${clip(end.result.summary)}`
            : `Attempt ${run.attempt} failed, ${words(end.error_class)}`
        return { ...row, kind: 'run', summary }
      }
      case 'run.output':
        return { ...row, kind: 'output', summary: clip(event.payload.text) }
      case 'run.usage': {
        const { delta } = event.payload
        usage.tokens += delta.tokens
        for (const model of delta.models) {
          usage.input_tokens += model.input_tokens
          usage.output_tokens += model.output_tokens
        }
        if (delta.cost !== null) usage.cost = (usage.cost ?? 0) + delta.cost
        const cost = delta.cost === null ? '' : `, ${formatCost(delta.cost)}`
        return { ...row, kind: 'usage', summary: `${formatTokens(delta.tokens)} tokens${cost}` }
      }
      case 'run.tool_called': {
        usage.tool_calls += 1
        const { tool, outward } = event.payload
        return {
          ...row,
          kind: 'tool',
          summary: `Called ${tool}${outward ? ', reaches outside the sandbox' : ''}`,
          tool: toolInfo(event.payload.call_id),
        }
      }
      case 'run.tool_returned': {
        const { ok, effect, error_class } = event.payload
        const info = toolInfo(event.payload.call_id)
        const name = info?.tool ?? 'Tool'
        const summary = ok
          ? `${name} returned${effect === 'none' ? '' : `, effect ${effect}`}`
          : `${name} failed${error_class ? `, ${words(error_class)}` : ''}`
        return { ...row, kind: 'tool', summary, ...(info ? { tool: info } : {}) }
      }
      case 'run.model_called': {
        const { capability, model } = event.payload
        return { ...row, kind: 'model', summary: `${capability} call${model ? ` to ${model}` : ''}` }
      }
      case 'run.model_returned': {
        usage.model_calls += 1
        const call = event.payload.usage
        return {
          ...row,
          kind: 'model',
          summary: `${formatTokens(call.input_tokens)} tokens in, ${formatTokens(call.output_tokens)} out${call.cache_hit ? ', cache hit' : ''}`,
        }
      }
      case 'artifact.stored': {
        const { artifact } = event.payload
        if (!artifacts.has(artifact.id)) artifacts.set(artifact.id, artifact)
        return {
          ...row,
          kind: 'artifact',
          artifact_id: artifact.id,
          summary: `Stored ${artifact.name}, ${artifact.media_type}, ${formatBytes(artifact.size)}`,
        }
      }
      default:
        return row
    }
  })

  return {
    rows,
    usage,
    artifacts: [...artifacts.values()],
    handoff_ms: input.measures?.handoff_ms ?? handoffFromEvents(events),
    last_seq: events.at(-1)?.seq ?? 0,
  }
}

// --- The task list, kept live from the event stream ---

export interface CrewLive {
  /** Tasks as the list call answered them. */
  listed: ReadonlyMap<string, Task>
  /** The newest task snapshot from the stream, with the time of its event and of the task's creation. */
  snapshots: ReadonlyMap<string, { task: Task; at: string; created_at: string | undefined }>
  /** The latest run snapshot of each task. */
  runs: ReadonlyMap<string, Run>
  /** Each task's events, in arrival order. buildTimeline orders them and drops repeats. */
  events: ReadonlyMap<string, readonly Event[]>
  bots: ReadonlyMap<string, string>
  last_seq: number
}

export const emptyCrew: CrewLive = {
  listed: new Map(),
  snapshots: new Map(),
  runs: new Map(),
  events: new Map(),
  bots: new Map(),
  last_seq: 0,
}

export function withListed(live: CrewLive, tasks: readonly Task[]): CrewLive {
  return { ...live, listed: new Map(tasks.map((task) => [task.id, task])) }
}

/** Folds stream events into the live list. An event at or below the last seq seen changes nothing. */
export function applyEvents(live: CrewLive, events: readonly Event[]): CrewLive {
  const fresh = events.filter((event) => event.seq > live.last_seq).sort((a, b) => a.seq - b.seq)
  if (fresh.length === 0) return live
  const snapshots = new Map(live.snapshots)
  const runs = new Map(live.runs)
  const byTask = new Map(live.events)
  const bots = new Map(live.bots)
  let lastSeq = live.last_seq
  for (const event of fresh) {
    if (event.seq <= lastSeq) continue
    lastSeq = event.seq
    switch (event.type) {
      case 'bot.created':
      case 'bot.updated':
      case 'bot.paused':
      case 'bot.retired':
        bots.set(event.payload.bot.id, event.payload.bot.name)
        break
      case 'task.created':
        snapshots.set(event.task_id, { task: event.payload.task, at: event.at, created_at: event.at })
        break
      case 'task.state_changed': {
        const previous = snapshots.get(event.task_id)
        snapshots.set(event.task_id, { task: event.payload.task, at: event.at, created_at: previous?.created_at })
        break
      }
      default:
        if ('run' in event.payload && event.task_id !== null) runs.set(event.task_id, event.payload.run)
    }
    if (event.task_id !== null) byTask.set(event.task_id, [...(byTask.get(event.task_id) ?? []), event])
  }
  return { ...live, snapshots, runs, events: byTask, bots, last_seq: lastSeq }
}

/** The task as the page shows it: the newer of the list answer and the stream's snapshot. */
function currentTask(
  listed: Task | undefined,
  snapshot: { task: Task; at: string; created_at: string | undefined } | undefined,
): Task {
  if (!snapshot) return listed!
  if (listed && listed.updated_at && Date.parse(listed.updated_at) > Date.parse(snapshot.at)) return listed
  return {
    ...listed,
    ...snapshot.task,
    created_at: listed?.created_at ?? snapshot.created_at,
    updated_at: snapshot.at,
  }
}

export interface TaskListItem {
  task: Task
  bot: string
  status: Status
  handoff_ms: number | null
}

/** Every known task, newest first. */
export function taskList(live: CrewLive): TaskListItem[] {
  const ids = new Set([...live.listed.keys(), ...live.snapshots.keys()])
  const items = [...ids].map((id): TaskListItem => {
    const task = currentTask(live.listed.get(id), live.snapshots.get(id))
    return {
      task,
      bot: live.bots.get(task.assignee_bot_id) ?? task.assignee_bot_id,
      status: taskStatus(task, live.runs.get(id) ?? null),
      handoff_ms: handoffFromEvents(live.events.get(id) ?? []),
    }
  })
  return items.sort(
    (a, b) => (b.task.created_at ?? '').localeCompare(a.task.created_at ?? '') || b.task.id.localeCompare(a.task.id),
  )
}

/** The newest snapshot of one task, if the list or the stream knows it. */
export function knownTask(live: CrewLive, id: string): Task | null {
  const listed = live.listed.get(id)
  const snapshot = live.snapshots.get(id)
  return listed || snapshot ? currentTask(listed, snapshot) : null
}

/**
 * A task state as the Console's states: its colour, icon and ring. A running task whose latest attempt ended with an
 * error shows as failed, and a second attempt that is starting shows as recovering, as in the office.
 */
export function taskStatus(task: Task, latestRun: Run | null): Status {
  const text = stateText(task)
  switch (task.state) {
    case 'queued':
    case 'waiting':
    case 'completed':
    case 'failed':
      return { activity: task.state, text }
    case 'canceled':
      return { activity: 'idle', text }
    case 'rejected':
      return { activity: 'failed', text }
    case 'running': {
      let activity: Activity = 'running'
      if (latestRun?.state === 'ended' && latestRun.error_class) return { activity: 'failed', text: 'run lost' }
      if (latestRun && latestRun.attempt > 1 && latestRun.state === 'starting') activity = 'recovering'
      return { activity, text: activity === 'recovering' ? `recovering, attempt ${latestRun!.attempt}` : text }
    }
  }
}
