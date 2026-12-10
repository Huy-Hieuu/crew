// The Console's view of the Crew data model: Crew, Chief, Bot, Task, Run, Event, Approval, Peer Crew.
// Field names are camelCase here; the Crew API speaks snake_case JSON, and a real client maps between them.

export interface Money {
  amount: number
  currency: 'USD'
}

export interface Crew {
  id: string
  name: string
  publicUrl: string
  budget: Money
  concurrencyCap: number
  status: 'active' | 'suspended'
}

export type BotRole = 'chief' | 'agent' | 'workflow'
export type Effect = 'allow' | 'ask' | 'deny'

export interface Permission {
  resource: string
  effect: Effect
}

export type WorkflowStepKind = 'tool' | 'agent' | 'branch' | 'for_each' | 'approval' | 'wait'

export interface WorkflowStep {
  id: string
  kind: WorkflowStepKind
  title: string
}

export interface Bot {
  id: string
  crewId: string
  role: BotRole
  name: string
  mission: string
  backend: string
  /** A Workflow Bot with no agent step uses no model at all. */
  model: string | null
  permissionProfile: string
  permissions: Permission[]
  budget: Money
  status: 'active' | 'paused' | 'retired'
  createdBy: string
  workflow: { name: string; version: number; steps: WorkflowStep[] } | null
}

export type TaskState = 'queued' | 'running' | 'waiting' | 'completed' | 'failed' | 'canceled' | 'rejected'
export type WaitingOn = 'owner_approval' | 'owner_input' | 'requester_input' | 'subtasks' | 'peer' | 'budget' | 'timer'
export type FailureOutcome =
  'stalled' | 'interrupted' | 'budget' | 'provider_error' | 'denied' | 'expired' | 'checks_failed'
export type OriginKind = 'owner' | 'chief' | 'bot' | 'trigger' | 'peer'
export type TrustLabel = 'own' | 'from_peer' | 'from_web'

export interface Artifact {
  id: string
  taskId: string
  name: string
  trust: TrustLabel
}

export interface Task {
  id: string
  crewId: string
  rootId: string
  parentId: string | null
  origin: { kind: OriginKind; ref: string }
  assigneeBotId: string | null
  /** Set when the work is delegated to a paired Crew instead of a bot. */
  peerId: string | null
  title: string
  /** The requester's own words, copied and never rewritten. */
  intent: string
  spec: string
  doneWhen: string[]
  authority: { tools: string[]; spendCap: Money; mayDelegate: boolean }
  dependsOn: string[]
  state: TaskState
  waitingOn: WaitingOn | null
  outcome: FailureOutcome | null
  result: string | null
}

export type RunState = 'starting' | 'running' | 'suspended' | 'ended'

export interface Run {
  id: string
  taskId: string
  botId: string
  attempt: number
  backend: string
  state: RunState
  errorClass: FailureOutcome | null
  /** Index of the workflow step in progress, for Workflow Bot runs. */
  step: number | null
  usage: { costUsd: number; tokens: number }
}

export type ApprovalState = 'pending' | 'approved' | 'denied' | 'expired'
export type ApprovalScope = 'once' | 'this_task' | 'standing_rule'
export type RiskClass = 'external_send' | 'spend' | 'destructive'

export interface Approval {
  id: string
  taskId: string
  runId: string | null
  requestedBy: string
  action: { type: string; summary: string; details: { label: string; value: string }[] }
  riskClass: RiskClass
  state: ApprovalState
  decidedBy: string | null
  /** The owner's own words, recorded with the decision. */
  words: string | null
  scope: ApprovalScope
}

export interface PeerGrant {
  services: string[]
  budget: Money
  needsApproval: boolean
}

export interface PeerCrew {
  id: string
  name: string
  agentCardUrl: string
  keyFingerprint: string
  status: 'pending' | 'active' | 'suspended' | 'revoked'
  inboundGrant: PeerGrant
  outboundGrant: PeerGrant
}

/** A delegated task as the peer reports it over A2A. */
export interface PeerTask {
  peerId: string
  taskId: string
  remoteTaskId: string
  service: string
  state: 'working' | 'completed'
  costUsd: number
}

export interface Message {
  seq: number
  from: 'owner' | 'chief'
  text: string
}

export type Actor =
  | { kind: 'owner' }
  | { kind: 'chief' }
  | { kind: 'supervisor' }
  | { kind: 'gateway' }
  | { kind: 'bot'; id: string }
  | { kind: 'peer'; id: string }

interface EventPayloads {
  'task.created': { task: Task }
  'task.state_changed': {
    from: TaskState
    to: TaskState
    waitingOn?: WaitingOn
    outcome?: FailureOutcome
    result?: string
    approvalId?: string
    artifacts?: Artifact[]
  }
  'task.message_sent': { from: 'owner' | 'chief'; text: string }
  'run.started': { run: Run; resumedFrom?: string }
  'run.output': { text: string; step?: number }
  'run.tool_called': { tool: string; decision: Effect; summary: string }
  'run.usage': { costUsd: number; tokens: number }
  'run.lost': { reason: string }
  'run.ended': { errorClass: FailureOutcome | null }
  'approval.requested': { approval: Approval }
  'approval.decided': { approvalId: string; state: 'approved' | 'denied'; words: string; scope: ApprovalScope }
  'bot.created': { bot: Bot }
  'chief.turn_started': Record<string, never>
  'chief.turn_ended': Record<string, never>
  'peer.task_sent': { peerId: string; remoteTaskId: string; service: string }
  'peer.result_received': { peerId: string; remoteTaskId: string; costUsd: number; artifacts: Artifact[] }
}

export type EventType = keyof EventPayloads

/** The fields a writer chooses. The Task Service adds the rest of the envelope. */
export type EventInput = {
  [T in EventType]: { type: T; taskId: string | null; runId: string | null; actor: Actor; payload: EventPayloads[T] }
}[EventType]

/** The event envelope. `seq` is a sequence per Crew, so a reader can resume from any point and detect a gap. */
export type CrewEvent = EventInput & {
  seq: number
  crewId: string
  /** The id of the root goal, carried on every event and across Crews. */
  traceId: string
  /** Milliseconds since the Crew's stream began. */
  at: number
}

/** Everything the Console shows. It is rebuilt by folding events onto a snapshot. */
export interface CrewState {
  crew: Crew
  bots: Bot[]
  tasks: Task[]
  runs: Run[]
  approvals: Approval[]
  peers: PeerCrew[]
  peerTasks: PeerTask[]
  artifacts: Artifact[]
  messages: Message[]
  chiefTurnActive: boolean
  lastSeq: number
}
