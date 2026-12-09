import { ARTIFACT_WRITE } from './tools/artifact-write.ts'
import { WEB_FETCH } from './tools/web-fetch.ts'

export { createToolGateway } from './gateway.ts'
export type { ToolCallRecorder, ToolGatewayOptions } from './gateway.ts'
export { decide, PHASE1_GRANT } from './decide.ts'
export type { Decision, ToolGrant } from './decide.ts'
export { envelope, escapeEnvelopeImitations, ENVELOPE_LINE } from './envelope.ts'
export { ToolError } from './tools/tool.ts'
export type { ToolErrorType, ToolOutput } from './tools/tool.ts'
export { WEB_FETCH, MAX_REDIRECTS, blockedAddressReason } from './tools/web-fetch.ts'
export type { WebFetchOptions } from './tools/web-fetch.ts'
export { ARTIFACT_WRITE } from './tools/artifact-write.ts'
export type { ArtifactSink } from './tools/artifact-write.ts'

/** The Phase 1 tools: the tool id used by events and grants, and the MCP name the model sees. */
export const PHASE1_TOOLS = Object.freeze([WEB_FETCH, ARTIFACT_WRITE])
