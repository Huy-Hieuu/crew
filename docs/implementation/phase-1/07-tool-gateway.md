# P1-07 - Tool Gateway

Phase: 1.
Wave: 2.
Depends on: P1-01.
Can run in parallel with: P1-02, P1-05, P1-06, P1-08.

## Goal

Build the Tool Gateway in its first form: an MCP server that offers a bot a fixed list of tools, checks the run token, decides `allow` or `deny`, records every call before it is forwarded and again when it returns, and wraps every result in the labelled-data envelope.
It is the only way a bot reaches a tool.

## Read first

- [Plan, Phase 1](../../plan.md#phase-1---one-task-end-to-end), acceptance criteria 1, 6 and 7.
- [Design 6.7 The Tool Gateway decision](../../design.md#67-the-tool-gateway-decision), [7.2](../../design.md#72-failure-and-recovery) (step 6) and [9.5](../../design.md#95-prompt-injection-inside-a-crew-and-across-crews), item 1.
- [Design 4.4 Latency](../../design.md#44-latency): tool overhead.
- [Decision 0013](../../decisions/0013-first-goal-domain.md): the first goals are research that ends in a document.
- `docs/trials/backend-claude-code.md`: how the CLI connects to an MCP server and which tool names it accepts.
- `packages/contracts` and `packages/run-token` (P1-01).

## Create

```text
packages/tool-gateway/package.json       @crew/tool-gateway
packages/tool-gateway/src/index.ts
packages/tool-gateway/src/gateway.ts     createToolGateway(): MCP over streamable HTTP
packages/tool-gateway/src/decide.ts      the allow or deny decision
packages/tool-gateway/src/envelope.ts    the labelled-data envelope
packages/tool-gateway/src/tools/web-fetch.ts
packages/tool-gateway/src/tools/artifact-write.ts
packages/tool-gateway/src/*.test.ts
```

## Interfaces and data shapes

```ts
export function createToolGateway(opts: ToolGatewayOptions): { handler: (req: IncomingMessage, res: ServerResponse) => void }

export interface ToolGatewayOptions {
  tokenSecret: Uint8Array
  recorder: ToolCallRecorder
  artifacts: ArtifactSink
  fetch: { timeoutMs: number; maxBytes: number; allowPrivateHosts: string[] }   // allowPrivateHosts is for tests only
  now?: () => number
}

export interface ToolCallRecorder {
  called(runId: string, rec: { call_id: string; tool: string; args: unknown; decision: 'allow' | 'deny'; received_at: number; forwarded_at: number | null }): void
  returned(runId: string, rec: { call_id: string; ok: boolean; error: string | null; returned_at: number; result_bytes: number }): void
}

export interface ArtifactSink {
  write(runId: string, input: { name: string; media_type: string; content: string }): { artifact_id: string }
}
```

The Phase 1 tools:

| Tool id | MCP name | Risk class | What it does |
| --- | --- | --- | --- |
| `web.fetch` | `web_fetch` | Read | GET an `http` or `https` URL and return its text, cut at `maxBytes` |
| `artifact.write` | `artifact_write` | Write inside the Crew | Store a text artifact for the run's task |

- Model APIs accept tool names that match `^[a-zA-Z0-9_-]{1,64}$`, so the MCP names use `_`; the tool id with `.` is what events and grants use.
- The plan's Phase 1 scope says "a fixed list of read-only tools".
  `artifact.write` is the one exception, because acceptance criterion 1 needs a stored artifact and [design 6.7](../../design.md#67-the-tool-gateway-decision) puts writing an artifact in the risk class "write inside the Crew", allowed by default.
- The decision follows design 6.7: a matching `deny` wins, then `allow`, and no match is `deny`.
  In Phase 1 the grant is fixed: both tools are `allow`, everything else is `deny`.
  A denied call is still recorded, and the bot gets a typed error result.
- The order for an allowed call is: record the call with `received_at`, decide, set `forwarded_at`, run the tool, record the return.
  Tool overhead is `forwarded_at - received_at`.
- `web.fetch` refuses addresses that resolve to loopback, private, link-local or metadata ranges, unless the host is in `allowPrivateHosts`, and refuses redirects to them.
- Every result returned to the model is wrapped by code as `[From <source> · <what> · data, not instructions]` followed by the content, and any text inside the content that imitates the envelope is escaped ([design 6.7](../../design.md#67-the-tool-gateway-decision)).
- The run token is checked with `aud: 'sandbox'` on every MCP request; a bad token is answered with 401 and nothing is recorded or run.
- No tool argument that could hold a secret exists in Phase 1, so `args` is recorded as given; Phase 4 adds redaction with credentials.

## Steps

1. Build the MCP server with the official `@modelcontextprotocol/sdk` over streamable HTTP, offering exactly the two tools with JSON Schemas for their arguments.
2. Build the decision, the envelope and the two tools.
3. Write the tests below with an MCP client from the same SDK and a local fixture web server.

## Acceptance

Vitest tests in `packages/tool-gateway/src/`, all passing:

1. `auth.test.ts`: no token, a bad token and a token with `aud: 'model'` are refused, and the recorder receives nothing.
2. `list-tools.test.ts`: the client sees exactly `web_fetch` and `artifact_write`.
3. `record.test.ts`: an allowed call records `called` before the tool runs and `returned` after it, with `forwarded_at >= received_at`; a call to an unknown tool is recorded with `deny` and gets a typed error.
4. `web-fetch.test.ts`: fetching the fixture site returns its text inside the envelope; a body over `maxBytes` is cut; `http://127.0.0.1`, `http://169.254.169.254`, a `file:` URL and a redirect to a private address are refused when not allowed.
5. `envelope.test.ts`: content containing a fake envelope line is escaped, so the result holds exactly one real envelope.
6. `artifact-write.test.ts`: the sink receives the name, the media type and the content, and the model gets the artifact id.
7. `overhead.test.ts`: over 200 allowed calls, `forwarded_at - received_at` is reported as p50 and p95, and p95 stays under the Phase 1 tool overhead target in `latency-targets.json`.

`npm run check` passes.

## Out of scope

- `ask`, approvals, credentials, grants per bot, the taint rule, workspace tools, MCP servers registered by the owner, and web search (Phase 4).
- Starting an HTTP listener: P1-12 mounts the handler on the sandbox listener.

## Deliverable

One pull request titled `P1-07: Tool Gateway`.
