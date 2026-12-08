import type { CrewEvent, CrewState } from './types'

export type ApprovalDecision = 'approved' | 'denied'

/**
 * The one seam between the Console and a Crew server.
 * The Console only reads the Crew API, so swapping the mock for an HTTP client changes nothing above this interface.
 */
export interface CrewClient {
  /** `GET /crews/{crew}` with its bots, tasks, approvals and peers: the state to fold later events onto. */
  getSnapshot(): Promise<CrewState>
  /** `GET /crews/{crew}/events?after={seq}`: the resumable event stream. Returns a function that stops it. */
  subscribe(afterSeq: number, onEvent: (event: CrewEvent) => void): () => void
  /** `POST /crews/{crew}/goals`: the goal becomes a root Task assigned to the Chief. */
  stateGoal(intent: string): Promise<void>
  /** `POST /approvals/{approval}/decision`, with the owner's own words. */
  decideApproval(approvalId: string, decision: ApprovalDecision, words: string): Promise<void>
}
