// Response shapes of the Phase 1 Crew API, mirroring components.schemas in openapi/crew-api.yaml.
import type { Artifact, Event, Run, Task } from './generated/contracts.ts'

export interface ToolCallMeasure {
  call_id: string
  tool: string
  /** forwarded_at minus received_at of the Tool Gateway records. */
  overhead_ms: number
}

export interface TaskMeasures {
  /** First model call of the task's run minus the task's ready time; null before the first model call. */
  handoff_ms: number | null
  tool_calls: ToolCallMeasure[]
}

/** GET /tasks/{task}. */
export interface TaskView {
  task: Task
  runs: Run[]
  events: Event[]
  artifacts: Artifact[]
  measures: TaskMeasures
}

/** GET /crews/{crew}/tasks: newest first; pass next_cursor as `cursor` for the next page. */
export interface TaskPage {
  tasks: Task[]
  next_cursor: string | null
}

/** GET /crews/{crew}/events?after={seq} as JSON; pass next_after as `after` for the next page. */
export interface EventPage {
  events: Event[]
  next_after: number
}

/** 200 answer of POST /runs/{run}/events. */
export interface RunReportAccepted {
  accepted: number
  duplicates: number
}

export type ApiErrorCode =
  'bad_request' | 'unauthorized' | 'forbidden' | 'not_found' | 'conflict' | 'stale_incarnation' | 'gone' | 'internal'

/** Every error answer of the Crew API. */
export interface ApiError {
  error: { code: ApiErrorCode; message: string }
}
