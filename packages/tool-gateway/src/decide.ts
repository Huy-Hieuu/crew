// The Tool Gateway decision (design 6.7): a matching deny wins, then allow, and no match is deny.
// Phase 1 has no `ask`; it arrives with approvals in Phase 4.

export type Decision = 'allow' | 'deny'

/** Tool id patterns: an exact id such as `web.fetch`, a package pattern such as `web.*`, or `*`. */
export interface ToolGrant {
  deny: readonly string[]
  allow: readonly string[]
}

/** The fixed Phase 1 grant: the two Phase 1 tools are allowed, everything else is denied. */
export const PHASE1_GRANT: ToolGrant = Object.freeze({
  deny: Object.freeze([]),
  allow: Object.freeze(['web.fetch', 'artifact.write']),
})

function matches(pattern: string, toolId: string): boolean {
  if (pattern === '*' || pattern === toolId) return true
  return pattern.endsWith('.*') && toolId.startsWith(pattern.slice(0, -1))
}

/** Decides one call; `toolId` is null when the bot named a tool the gateway does not know. */
export function decide(toolId: string | null, grant: ToolGrant = PHASE1_GRANT): Decision {
  if (toolId === null) return 'deny'
  if (grant.deny.some((pattern) => matches(pattern, toolId))) return 'deny'
  if (grant.allow.some((pattern) => matches(pattern, toolId))) return 'allow'
  return 'deny'
}
