# P1-10 - Stand-in model and fixture site

Phase: 1.
Wave: 1.
Depends on: P0-09.
Can run in parallel with: P1-01.

## Goal

Build the test kit that lets the Phase 1 end-to-end test run in CI with no vendor login: a stand-in model endpoint that speaks the part of the Anthropic Messages API that Claude Code uses and plays a fixed script, and a small fixture web site for `web.fetch`.
The real `claude` CLI runs against it unchanged, through the Model Gateway, so CI tests the real path except the vendor itself.

## Read first

- [Plan, Phase 1](../../plan.md#phase-1---one-task-end-to-end): the risk about CI and a signed-in CLI.
- `docs/trials/phase-0-exit.md`: the CI decision.
  If it chose a login stored as a CI secret instead of a stand-in endpoint, stop and report it, because this task would then not be needed.
- `docs/trials/backend-claude-code.md` and its event sample: which endpoints the CLI calls, including side calls such as a small model for titles, and the request and response shapes.
- Anthropic's Messages API reference for streaming events (`message_start`, `content_block_start`, `content_block_delta`, `content_block_stop`, `message_delta`, `message_stop`) and `tool_use` blocks.

## Create

```text
packages/testkit/package.json          @crew/testkit
packages/testkit/src/index.ts
packages/testkit/src/stand-in-model.ts startStandInModel()
packages/testkit/src/scripts.ts        the scripted conversations
packages/testkit/src/fixture-site.ts   startFixtureSite()
packages/testkit/src/*.test.ts
packages/testkit/src/claude-cli.test.ts   runs the real CLI against the stand-in when it is installed
```

## Interfaces and data shapes

```ts
export function startStandInModel(opts: { script: ScriptName; port?: number }): Promise<StandInModel>

export interface StandInModel {
  url: string                                  // set as the Model Gateway's Anthropic upstream in tests
  requests(): { path: string; model: string | null; offeredTools: string[]; hasAuthorization: boolean; at: number }[]
  usageTotals(): { input: number; output: number; cacheRead: number; cacheWrite: number }
  close(): Promise<void>
}

export type ScriptName = 'research-one-page' | 'fail-provider-error'

export function startFixtureSite(): Promise<{ url: string; pages: Record<string, string>; close(): Promise<void> }>
```

The `research-one-page` script, for the main model:

1. First request: answer with a `tool_use` of `mcp__<server>__web_fetch` for the fixture site's `/vendor-a` page (the exact prefix comes from the trial note).
2. Second request, which carries the tool result: answer with a `tool_use` of `mcp__<server>__artifact_write` with the name `comparison.md`, media type `text/markdown`, and fixed content that quotes a line from the fetched page.
3. Third request: answer with a final text block and `stop_reason: end_turn`.

Rules:

- Find the step by the number of tool results in the request, not by a counter, so retries and resumes get the same answer.
- If a request does not offer the expected tool, answer with a clear error text and record it, so a broken configuration fails loudly.
- Side requests the CLI makes (other models, other endpoints the trial note lists) get a minimal valid answer.
- Every answer is streamed as server-sent events when the request asks for a stream, and as JSON otherwise, with fixed, non-zero usage numbers.
- `fail-provider-error` answers every main-model request with a 529 overloaded error, for the failure path.
- Any authorization value is accepted and never logged; `hasAuthorization` only records that one was present.

## Steps

1. Write the fixture site: a few static pages with known text.
2. Write the stand-in model and the two scripts.
3. Write the tests below.
4. Add a step to `.github/workflows/ci.yml` that installs the Claude Code CLI at the version pinned in the trial note, so `claude-cli.test.ts` runs in CI.

## Acceptance

Vitest tests in `packages/testkit/src/`, all passing:

1. `stand-in-model.test.ts`: with a plain HTTP client, the three steps of `research-one-page` come back in order for streamed and non-streamed requests; the same request sent twice gets the same answer; `usageTotals()` matches the sum of the usage in the answers.
2. `fail.test.ts`: `fail-provider-error` answers with 529 and the Anthropic error body shape.
3. `fixture-site.test.ts`: each page returns its known text.
4. `claude-cli.test.ts`: with the real CLI pointed at the stand-in (base URL and a placeholder API key, built-in tools off, and a small local MCP server offering `web_fetch` and `artifact_write`), the CLI completes the scripted run and its final result event reports the stand-in's usage.
   It runs in CI; where the CLI is not installed it prints a skip line.

`npm run check` passes.

## Out of scope

- Any other vendor API.
- Being a general mock of the Messages API: only what the scripts and the CLI's side calls need.

## Deliverable

One pull request titled `P1-10: Stand-in model and fixture site`.
