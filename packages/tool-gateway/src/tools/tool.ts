// Shared shapes of the Phase 1 tools behind the Tool Gateway.

/** The kinds of typed error a bot can get back from the Tool Gateway. */
export type ToolErrorType =
  | 'denied'
  | 'invalid_arguments'
  | 'refused'
  | 'timeout'
  | 'cancelled'
  | 'too_many_redirects'
  | 'http_status'
  | 'fetch_failed'
  | 'artifact_write_failed'
  | 'internal'

/** A failure the bot is told about by type; the message is written for the model and holds no secret. */
export class ToolError extends Error {
  readonly type: ToolErrorType

  constructor(type: ToolErrorType, message: string) {
    super(message)
    this.name = 'ToolError'
    this.type = type
  }
}

/** What a tool returns before the gateway wraps it in the envelope. */
export interface ToolOutput {
  /** Where the content came from, such as the fetched URL. */
  source: string
  /** What the content is, such as `web page, HTTP 200`. */
  what: string
  content: string
  structured: Record<string, unknown>
}
