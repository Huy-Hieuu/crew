// Phase 0 drafts. Schemas own wire validation; README.md owns semantics and evidence limits.
export type ErrorClass =
  | 'plan_limit'
  | 'login_expired'
  | 'provider_error'
  | 'rate_limit'
  | 'malformed_request'
  | 'interrupted'
  | 'process_lost'
  | 'permission_denied'
  | 'budget_exceeded'
  | 'checks_failed'
  | 'unsupported_capability'
  | 'protocol_error'
  | 'unknown'

export type Outcome = 'stalled' | 'interrupted' | 'budget' | 'provider_error' | 'denied' | 'expired' | 'checks_failed'

export interface Capabilities {
  resume: boolean
  interrupt: boolean
  approvals: 'callback' | 'gateway' | 'none'
  usage: 'events' | 'gateway' | 'none'
  messages: boolean
}

export interface ModelUsage {
  model: string
  input_tokens: number
  output_tokens: number
  cache_read_tokens: number
  // Null means unavailable, not a measured zero (Codex does not expose cache writes).
  cache_write_tokens: number | null
}

export interface UsageTotals {
  tokens: number
  models: ModelUsage[]
  cost: number | null
}

export interface Result {
  summary: string
  artifact_ids: string[]
}

// Opaque CLI references are private runtime data; paths are relative to the bot volume.
export interface SessionRef {
  backend: string
  bot_id: string
  volume_ref: string
  session_id: string
  session_path: string
}

export interface Action {
  call_id: string
  tool: string
  outward: boolean
}

export type DoneCheck =
  | { check: 'artifact_exists'; name: string }
  | { check: 'schema_validates'; artifact_id: string; schema_artifact_id: string }
  | { check: 'command_exits_zero'; argv: string[] }
  | { check: 'statement'; text: string }

export interface TaskBrief {
  title: string
  intent: string
  spec: string
  inputs: { artifact_id: string }[]
  done_when: DoneCheck[]
  authority: { tools: string[]; token_cap: number; may_delegate: boolean }
}

export interface RunSpec {
  crew_id: string
  bot_id: string
  task_id: string
  run_id: string
  attempt: number
  // Nonsecret fencing generation, separate from gateway authentication credentials.
  incarnation: string
  backend: string
  model: string
  brief: TaskBrief
  volume_ref: string
  workspace_path: string
  model_gateway_url: string
  tool_gateway_url: string
  max_turns: number
}

export interface InboxMessage {
  id: string
  text: string
  source_event_seq: number
}

export type RunEvent =
  | { type: 'started'; session_ref: SessionRef }
  | { type: 'output'; text: string }
  | { type: 'tool_call'; call_id: string; tool: string; outward: boolean }
  | { type: 'tool_result'; call_id: string; ok: boolean }
  | { type: 'approval_request'; action: Action }
  | ({ type: 'usage'; turn_id: string } & UsageTotals)
  | { type: 'turn_ended'; turn_id: string }
  | { type: 'completed'; result: Result }
  | { type: 'failed'; error_class: ErrorClass; retry_at: string | null }

export interface RunEventReport {
  incarnation: string
  events: { local_seq: number; event: RunEvent }[]
}

export interface ExecutionBackend {
  describe(): Capabilities
  start(run: RunSpec): Promise<SessionRef>
  send(session: SessionRef, message: InboxMessage): Promise<'delivered' | 'refused' | 'unknown'>
  interrupt(session: SessionRef): Promise<void>
  resume(session: SessionRef, run: RunSpec): Promise<SessionRef>
  stop(session: SessionRef): Promise<void>
  events(session: SessionRef): AsyncIterable<RunEvent>
}
