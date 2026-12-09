// The Execution Backend interface (design 6.3), carried over from docs/contracts/execution-backend.ts.
// Wire types come from the generated schema types; this file adds the in-process types.
import type { Action, ErrorClass, Result, RunEvent, SessionRef, Task } from './generated/contracts.ts'

export type { Action, ErrorClass, Result, RunEvent, SessionRef }

/** Declared by the adapter, never guessed; rules read capabilities, never backend names. */
export interface Capabilities {
  resume: boolean
  interrupt: boolean
  approvals: 'callback' | 'gateway' | 'none'
  usage: 'events' | 'gateway' | 'none'
  messages: boolean
}

/** The exact task brief a backend runs: copied from the Task, with intent byte for byte and no credential. */
export type TaskBrief = Pick<Task, 'title' | 'intent' | 'spec' | 'inputs' | 'done_when' | 'authority'>

/**
 * What the Agent Runner needs to run one attempt, written by the Supervisor to /run/crew/run-spec.json.
 * The run tokens are separate files (/run/crew/run-token and /run/crew/model-token) and never part of the spec.
 */
export interface RunSpec {
  crew_id: string
  bot_id: string
  task_id: string
  run_id: string
  attempt: number
  /** Nonsecret fencing generation, separate from gateway authentication credentials. */
  incarnation: string
  backend: string
  model: string
  brief: TaskBrief
  volume_ref: string
  workspace_path: string
  /** The Model Gateway listener as seen from inside the sandbox. */
  model_gateway_url: string
  /** The sandbox listener as seen from inside the sandbox: the Tool Gateway and `POST /runs/{run}/events`. */
  tool_gateway_url: string
  max_turns: number
  /** The session to resume after a loss or a wait, or null to start a new one. */
  resume_session: SessionRef | null
}

export interface InboxMessage {
  /** Stable delivery key. */
  id: string
  text: string
  /** The committed inbox entry this message comes from. */
  source_event_seq: number
}

export type SendResult = 'delivered' | 'refused' | 'unknown'

export interface ExecutionBackend {
  describe(): Capabilities
  start(run: RunSpec): Promise<SessionRef>
  /** `unknown` means the caller must reconcile, never send again blindly. */
  send(session: SessionRef, message: InboxMessage): Promise<SendResult>
  interrupt(session: SessionRef): Promise<void>
  resume(session: SessionRef, run: RunSpec): Promise<SessionRef>
  stop(session: SessionRef): Promise<void>
  events(session: SessionRef): AsyncIterable<RunEvent>
}
