# P0-03 - Backend trial harness

Phase: 0.
Wave: 2.
Depends on: P0-01.
Can run in parallel with: P0-02, P0-07.

## Goal

Build the shared rig that the two backend trials (P0-04 and P0-05) run in: a hardened container with a closed network, a stand-in LLM Gateway that passes model calls through and counts usage, a stand-in tool server that can hold a tool call until it is released, and a marker check that scans every model request.
Prove the network recipe on its own, before any vendor CLI is involved.

## Read first

- [Plan, Phase 0](../../plan.md#phase-0---prove-the-risky-assumptions): the backend trial.
- [Design 3.5 Sandbox](../../design.md#35-sandbox), [6.4 The Sandbox Provider interface](../../design.md#64-the-sandbox-provider-interface) and [9.2 Credential isolation](../../design.md#92-credential-isolation).
- [Design 9.7 Isolation between Crews and between bots](../../design.md#97-isolation-between-crews-and-between-bots).
- [Decision 0005](../../decisions/0005-sandbox.md) and [decision 0011](../../decisions/0011-model-payment.md).
- [Design 13.4](../../design.md#134-facts-about-the-public-protocols-that-shaped-the-design): the notes on Claude Code gateways and the Codex sign-in.

## Create

```text
trials/backend-harness/package.json       @crew-trial/backend-harness, scripts: trial (the self-test)
trials/backend-harness/sandbox.Dockerfile  base image: Debian slim, Node 26, user crew (uid 10001)
trials/backend-harness/src/network.ts      create and remove the closed network and the relay
trials/backend-harness/src/sandbox.ts      run, kill and inspect hardened containers
trials/backend-harness/src/llm-gateway.ts  the stand-in LLM Gateway
trials/backend-harness/src/tool-server.ts  the stand-in tool server (MCP)
trials/backend-harness/src/markers.ts      plant markers, scan for them
trials/backend-harness/src/timing.ts       timestamps and percentiles
trials/backend-harness/src/index.ts        the harness API below
trials/backend-harness/src/self-test.ts    the network and gateway self-test
docs/trials/backend-harness.md             the note: the network recipe and how to use the harness
```

## Interfaces and data shapes

The harness API that P0-04 and P0-05 import:

```ts
export interface Harness {
  llm: { url: string; usage(runId: string): Usage; requests(runId: string): RecordedRequest[] }
  tools: { url: string; heldCalls(): HeldCall[]; release(callId: string, answer: 'allow' | 'deny'): void }
  markers: { fileMarker: string; envMarker: string; leaks(): MarkerLeak[] }
  runSandbox(spec: TrialSandboxSpec): Promise<TrialSandbox>
  stop(): Promise<void>
}
export function startHarness(opts: { upstreams: Record<string, string> }): Promise<Harness>

export interface TrialSandboxSpec {
  image: string
  cmd: string[]
  env: Record<string, string>
  mounts: { source: string; target: string; readOnly: boolean }[]   // named volumes or host directories
  runId: string
}
export interface TrialSandbox { id: string; logs(): AsyncIterable<string>; kill(): Promise<void>; wait(): Promise<number> }

export interface Usage { requests: number; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number }
export interface RecordedRequest { runId: string; startedAt: number; path: string; model: string | null; offeredTools: string[] }
```

Hardened container flags (record the final set in the note):
`--cap-drop ALL`, `--security-opt no-new-privileges`, `--user 10001:10001`, `--read-only` with a `tmpfs` for `/tmp`, `--pids-limit`, `--memory 1g`, `--cpus 1`, no Docker socket, and the closed network only.

The closed network, starting recipe:

- `docker network create --internal crew-trial-sandbox`: containers on it have no route out.
- A relay container joined to both `crew-trial-sandbox` and the default bridge forwards only the stand-in gateway ports to the harness on the host.
  The sandbox reaches the gateways by the relay's name and nothing else.
- Verify the recipe on both Linux and Docker Desktop if both are available, and write down any difference.

The stand-in LLM Gateway:

- Accepts requests for each upstream base path (for example `/anthropic/` to `https://api.anthropic.com`) and forwards them unchanged, streaming both ways without buffering.
- Passes the `authorization`, `x-api-key` and cookie headers through untouched, and never logs or stores their values.
  It logs header names only.
- Identifies the run from a header the CLI can be told to send (for Claude Code, `ANTHROPIC_CUSTOM_HEADERS`) or, failing that, from a path prefix.
  The trials record which one works.
- Reads usage from JSON responses and from server-sent event streams, as the bytes pass.
- Records, per request, the start time, the model and the names in the request's `tools` array, so a trial can see which tools the model was offered.
- Scans every request body for the markers.
- Has a second mode, a plain `HTTPS_PROXY` tunnel with `CONNECT` to the vendor's hosts only, for a CLI that cannot be pointed at a base URL.
  In this mode it cannot count usage; that is the fallback of the plan's acceptance criterion 2.

The stand-in tool server:

- An MCP server over streamable HTTP, built with the official `@modelcontextprotocol/sdk`.
- Tools: `lookup` (returns fixed text) and `send` (marked as an outward action), with names that match `^[a-zA-Z0-9_-]{1,64}$`, because model APIs reject other names.
- When told to hold, a call to `send` does not return until `release()` is called, which is how the tool gateway pattern pauses a call ([design 6.7](../../design.md#67-the-tool-gateway-decision)).
- It also offers a `permission` tool that a CLI permission callback can call; it holds the same way.

Markers: two random strings, one written to a file `MARKER.txt` placed next to the vendor's login files (never inside them) and one set as the environment variable `CREW_TRIAL_MARKER` in the sandbox.
`leaks()` lists every model request whose body contains either marker.

## Steps

1. Build the base image and the hardened run helper.
2. Build the closed network and the relay.
3. Build the stand-in LLM Gateway, with a unit test against a local fake upstream that streams server-sent events: bytes arrive before the upstream finishes, usage is counted, and auth headers arrive unchanged.
4. Build the stand-in tool server, with a test that a held call returns only after `release()`.
5. Build the marker plant and scan.
6. Write the self-test (`npm run trial -w trials/backend-harness`): start the harness, run a sandbox with a small Node script that tries each connection below, and print `PASS` or `FAIL` per check.
7. Write `docs/trials/backend-harness.md`: the exact network recipe, the container flags, how a trial uses the harness, and the self-test output.

## Acceptance

`npm run trial -w trials/backend-harness` prints `PASS` for each check and `RESULT: PASS`:

1. From the sandbox, the stand-in LLM Gateway and the stand-in tool server answer through the relay.
2. From the sandbox, a TCP connection to `1.1.1.1:443`, to `8.8.8.8:53` and to the host's address on another port fails, and resolving `example.com` fails.
3. In the sandbox, `id -u` is `10001`, the effective capability set in `/proc/self/status` is all zero, and writing to `/` fails.
4. A request through the stand-in LLM Gateway to a local fake upstream streams, is counted, and keeps its auth header unchanged; the gateway log has no header value.
5. A held `send` call returns only after release.
6. A request body containing a marker is listed by `leaks()`.

`npm run check` passes.

## Out of scope

- Any vendor CLI (P0-04 and P0-05).
- Product code: the real Sandbox Provider is P1-05 and the real LLM Gateway is P1-06.
- Workspace containers.

## Deliverable

One pull request titled `P0-03: Backend trial harness` with the harness and `docs/trials/backend-harness.md`.
