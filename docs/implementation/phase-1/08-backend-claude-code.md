# P1-08 - Claude Code backend

Phase: 1.
Wave: 2.
Depends on: P1-01.
Can run in parallel with: P1-02, P1-05, P1-06, P1-07.
Needs: the owner's Claude Code login for the live test only.

## Goal

Build the Claude Code Execution Backend: it runs `claude` in headless mode with its built-in tools off, its tools only from the Tool Gateway and its model calls only through the Model Gateway, and turns the CLI's event stream into the normalized `RunEvent` stream.
It runs inside the sandbox, inside the Agent Runner (P1-09).

## Read first

- [Design 3.4 Agent runtime](../../design.md#34-agent-runtime) and [6.3 The Execution Backend interface](../../design.md#63-the-execution-backend-interface).
- [Decision 0004](../../decisions/0004-agent-runtime.md) and [decision 0016](../../decisions/0016-model-gateway.md).
- `docs/trials/backend-claude-code.md`: the CLI version, the flags, the environment, the mount layout, the event mapping table and the error cases.
  This brief follows that note; where the note and this brief differ, the note wins.
- `docs/trials/backend-claude-code/events-sample.jsonl`.
- `packages/contracts` (P1-01): `ExecutionBackend`, `Capabilities`, `RunSpec`, `SessionRef`, `RunEvent`, `ErrorClass`.

## Create

```text
packages/backend-claude-code/package.json      @crew/backend-claude-code, with a `crew.runtimes` manifest entry
packages/backend-claude-code/src/index.ts
packages/backend-claude-code/src/backend.ts    createClaudeCodeBackend()
packages/backend-claude-code/src/args.ts       the command line and environment for start and resume
packages/backend-claude-code/src/brief.ts      the prompt built from the task contract
packages/backend-claude-code/src/parse.ts      CLI event lines to RunEvent
packages/backend-claude-code/src/errors.ts     CLI and vendor errors to ErrorClass
packages/backend-claude-code/test/fake-claude.ts   a fake CLI that replays fixtures
packages/backend-claude-code/test/fixtures/*.jsonl
packages/backend-claude-code/src/*.test.ts
packages/backend-claude-code/src/claude.live.test.ts
```

## Interfaces and data shapes

```ts
export function createClaudeCodeBackend(opts: {
  bin?: string                    // default 'claude'; tests point it at the fake
  configDir: string               // the layout from the trial note
  modelGatewayUrl: string
  toolGatewayUrl: string          // the MCP endpoint on the sandbox listener
  runToken: string                // sent to both gateways as the trial note says
}): ExecutionBackend
```

- `describe()` returns the capabilities the trial proved, for example `resume: true`, `interrupt: true`, `usage: 'events'`, `approvals: 'gateway'`, `messages: false`.
  It never guesses.
- `start(run)` writes the MCP configuration that names only the Tool Gateway (with the run token header), builds the brief, chooses a session id, and spawns the CLI with the trial's flags: headless, structured output, built-in tools off, strict MCP configuration, the Model Gateway as the base URL.
- `resume(session, run)` spawns the CLI with the same configuration and the resume flag for the session id.
- `send()` answers `refused` in Phase 1, because messages to a running task come in Phase 3, and `describe()` says `messages: false`.
- `interrupt()` sends the signal the trial found ends the current turn and keeps the session; `stop()` ends the process with a grace period, then kills it.
- `events()` reads the CLI's stdout line by line and yields `RunEvent`s using the trial's mapping table.
  An unparseable line becomes a `failed` event with `error_class: 'provider_error'` only if the process also exits non-zero; otherwise it is reported as `output`.
  A process that exits without a final result yields `failed`.
- `usage` events carry the four token counts per model, so the total compares with the Model Gateway's count.
- The brief contains the task's title, the requester's `intent` copied exactly, the `spec`, the `done_when` items, the inputs, and fixed instructions: use `artifact_write` to store the result document, then end with a short summary.
  The brief never contains a secret or the run token.

## Steps

1. Copy the flags, environment and mapping from the trial note into `args.ts` and `parse.ts`.
2. Build the fixtures from the trial's event sample: a full successful run, a run killed mid-turn, an authentication failure, a usage-limit answer, and a provider error.
3. Write `fake-claude.ts`: it checks it received the expected flags, then replays a fixture chosen by an environment variable, with realistic delays.
4. Build the backend.
5. Write the tests below.

## Acceptance

Vitest tests, all passing:

1. `args.test.ts`: start and resume produce the exact command line and environment from the trial note; the built-in tools flag and the strict MCP flag are always present; the run token appears only where the trial note puts it.
2. `parse.test.ts`: each fixture yields the expected `RunEvent` sequence, ending in exactly one `completed` or `failed`.
3. `errors.test.ts`: the authentication fixture gives the error class for an expired login, the usage-limit fixture gives the class for the plan's limit with its reset time if present, and the provider error gives `provider_error`.
4. `lifecycle.test.ts` (fake CLI): `interrupt` and `stop` end the process as specified; `stop` kills a process that ignores the first signal after the grace period.
5. `brief.test.ts`: the `intent` is copied byte for byte; the brief has no token-shaped string.
6. `manifest.test.ts`: the package manifest declares one runtime with the id `claude-code` and an entry that exports `createClaudeCodeBackend`, and the capabilities it returns match `describe()`.
7. `claude.live.test.ts`, run only with `CREW_LIVE=1` on a machine with the owner's login: a short brief, with the base URL left at the vendor default and a local stand-in for the Tool Gateway, completes with `completed` and a non-zero usage.
   Without `CREW_LIVE=1` it prints a skip line.

`npm run check` passes.

## Out of scope

- The Codex backend (Phase 7).
- Reporting events to the server and heartbeats (P1-09).
- Approval requests from the CLI (Phase 4).

## Deliverable

One pull request titled `P1-08: Claude Code backend`.
