// CLI and vendor errors to ErrorClass, from safe structured fields only: never raw error text or stderr.
//
// Provisional (docs/contracts/README.md, "Errors and task outcomes"): the trial captured no subscription error,
// so the fields read here follow the Claude Code 2.1 stream-json shapes and must be confirmed with a live run:
// - `assistant.error`: `authentication_failed`, `billing_error`, `rate_limit`, `invalid_request`, `server_error`, `unknown`;
// - `rate_limit_event.rate_limit_info`: `status` (`allowed`, `allowed_warning`, `rejected`) and `resetsAt` in epoch seconds;
// - `result`: `subtype` (`success`, `error_max_turns`, `error_during_execution`, ...), `is_error` and `api_error_status`.
import type { ErrorClass } from '@crew/contracts'

export interface Failure {
  error_class: ErrorClass
  retry_at: string | null
}

/** What the parser saw before the end of a turn that bears on its error class. */
export interface ErrorSignals {
  /** The `error` field of the last assistant message that carried one. */
  assistantError: string | null
  /** The last `rate_limit_event` whose status was `rejected`: the plan's usage limit was reached. */
  planLimit: { resetsAt: number | null } | null
}

const assistantErrors: Record<string, ErrorClass> = {
  authentication_failed: 'login_expired',
  billing_error: 'plan_limit',
  rate_limit: 'rate_limit',
  invalid_request: 'malformed_request',
  server_error: 'provider_error',
  unknown: 'provider_error',
}

function statusClass(status: number): ErrorClass {
  if (status === 401 || status === 403) return 'login_expired'
  if (status === 429) return 'rate_limit'
  if (status >= 400 && status < 500) return 'malformed_request'
  return 'provider_error'
}

/** An epoch-seconds reset time as an ISO 8601 UTC string, or null when absent or not a sane number. */
export function resetTime(resetsAt: unknown): string | null {
  if (typeof resetsAt !== 'number' || !Number.isFinite(resetsAt) || resetsAt <= 0) return null
  return new Date(resetsAt * 1000).toISOString()
}

/** Classifies an error `result` event (is_error true or an `error_*` subtype). */
export function classifyResult(result: Record<string, unknown>, signals: ErrorSignals): Failure {
  if (signals.planLimit) return { error_class: 'plan_limit', retry_at: resetTime(signals.planLimit.resetsAt) }
  const known = signals.assistantError === null ? undefined : assistantErrors[signals.assistantError]
  if (known) return { error_class: known, retry_at: null }
  if (typeof result.api_error_status === 'number')
    return { error_class: statusClass(result.api_error_status), retry_at: null }
  if (result.subtype === 'error_max_turns') return { error_class: 'budget_exceeded', retry_at: null }
  return { error_class: 'provider_error', retry_at: null }
}

/** How the CLI process ended. `stoppedBy` is set when the backend itself signalled it. */
export interface ProcessExit {
  code: number | null
  signal: NodeJS.Signals | null
  stoppedBy?: 'stop' | 'interrupt'
}

/** Classifies a CLI process that ended without a final result. */
export function classifyExit(exit: ProcessExit, signals: ErrorSignals): Failure {
  if (exit.stoppedBy) return { error_class: 'interrupted', retry_at: null }
  if (exit.signal !== null) return { error_class: 'process_lost', retry_at: null }
  if (signals.planLimit || signals.assistantError !== null) return classifyResult({}, signals)
  if (exit.code === 0) return { error_class: 'protocol_error', retry_at: null }
  return { error_class: 'provider_error', retry_at: null }
}
