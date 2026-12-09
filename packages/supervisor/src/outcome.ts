// Maps a failed run's error class to the task outcome (docs/contracts/README.md, "Errors and task outcomes").
// Phase 1 has no waits and no retries, so each class takes the outcome its handling ends in once recovery is used up.
import type { ErrorClass, Outcome } from '@crew/contracts'

const OUTCOME: Readonly<Record<ErrorClass, Outcome>> = Object.freeze({
  // An expired wait on quota or on the owner's sign-in ends as expired; Phase 1 has no wait.
  plan_limit: 'expired',
  login_expired: 'expired',
  rate_limit: 'provider_error',
  provider_error: 'provider_error',
  malformed_request: 'provider_error',
  interrupted: 'interrupted',
  // A confirmed loss that cannot be resumed; resume comes in Phase 2.
  process_lost: 'stalled',
  permission_denied: 'denied',
  budget_exceeded: 'budget',
  checks_failed: 'checks_failed',
  unsupported_capability: 'provider_error',
  protocol_error: 'provider_error',
  sandbox_failed: 'provider_error',
  unknown: 'stalled',
})

export function outcomeFor(errorClass: ErrorClass): Outcome {
  return OUTCOME[errorClass]
}
