# P1-09 - Agent Runner and sandbox image

Phase: 1.
Wave: 3.
Depends on: P1-08.
Can run in parallel with: P1-03, P1-04.
Needs: Docker.

## Goal

Build the Agent Runner, the program that runs inside a sandbox: it reads its run spec, runs one backend session, and reports every event to the server in batches, with heartbeats, retries and a bounded buffer.
Build the sandbox image that holds it and the pinned Claude Code CLI.

## Read first

- [Design 4.2](../../design.md#42-core-parts-and-front-ends) (core part 4, the Runtime), [6.2](../../design.md#62-the-event-envelope) (heartbeats and incarnation tokens) and [6.10](../../design.md#610-the-crew-api) (`POST /runs/{run}/events`).
- [Design 7.2 Failure and recovery](../../design.md#72-failure-and-recovery): the runner buffers and retries when the server is down.
- [Design 8 Failure modes](../../design.md#8-failure-modes-and-recovery): the row about a database that cannot be written.
- `docs/trials/backend-claude-code.md`: the image contents, the CLI version, the user and the mount layout.
- `packages/contracts` (P1-01): `RunSpec`, `RunEventReport`; `packages/backend-claude-code` (P1-08).

## Create

```text
apps/agent-runner/package.json        @crew/agent-runner; scripts: start, image:build
apps/agent-runner/Dockerfile          the sandbox image, built from the repository root
apps/agent-runner/src/main.ts         entry point
apps/agent-runner/src/reporter.ts     batching, heartbeats, retries, buffer
apps/agent-runner/src/run.ts          start or resume the backend session and pump events
apps/agent-runner/src/*.test.ts
apps/agent-runner/src/image.docker.test.ts
```

Add `apps/agent-runner` to the root `workspaces` list and keep `tsconfig.json` covering it.

## Interfaces and data shapes

Inputs inside the sandbox, all read-only, written by the Supervisor through the Sandbox Provider:

```text
/run/crew/run-spec.json     RunSpec: run id, task brief, backend, model, gateway URLs, session to resume if any
/run/crew/run-token         the run token, aud 'sandbox' (reports and tools)
/run/crew/model-token       the run token, aud 'model'
```

The report request, as the contracts define it:

```text
POST <sandbox gateway URL>/runs/{run_id}/events
Authorization: Bearer <run token>
{ "incarnation": "...", "events": [ { "local_seq": 7, "at": "2026-01-01T00:00:00.000Z", "event": { "type": "output", "text": "..." } } ] }
```

Behaviour:

- Events are sent in order, in batches: a batch is sent when it reaches 50 events or 200 ms after its first event, whichever comes first.
  `started`, `completed` and `failed` are sent at once, without waiting for the batch timer, because they are on the hand-off and continue paths.
- An empty batch is sent as a heartbeat every 5 seconds while nothing else is sent (configurable).
- `local_seq` starts at 1 per incarnation and never repeats; a retried batch is sent with the same numbers, so the server drops duplicates.
- A failed send is retried with capped exponential backoff, keeping the order.
  After a give-up time with no successful send (configurable, default 10 minutes), the runner stops the backend and exits with code 2.
  Events wait in a buffer with a bound (configurable, default 10,000 events); when the buffer is full the runner interrupts the backend and keeps retrying, so no event is dropped ([design 8](../../design.md#8-failure-modes-and-recovery)).
- An answer of 409 (stale incarnation) or 410 (run ended) stops the backend and exits; there is no point continuing an attempt the server no longer accepts.
- On `SIGTERM` the runner stops the backend, flushes what it can within a short grace period, and exits.
- Exit codes: 0 after `completed` was delivered, 1 after `failed` was delivered, 2 when the report could not be delivered, 3 for a stale or ended run.
- The runner never prints the run tokens, and passes to the backend only what the backend needs.
- The runner finds the backend named in `RunSpec.backend` through the `crew.runtimes` entry of the installed runtime packages, and imports no backend package by name ([design 4.5](../../design.md#45-extension-points-and-packages)).

The image:

- Built from the repository root, based on the Node 26 slim image, with the Claude Code CLI installed at the version pinned in the trial note.
- Contains only `apps/agent-runner`, the packages it imports and their production dependencies.
- Runs as a non-root user with the uid the Sandbox Provider uses, with `node apps/agent-runner/src/main.ts` as its command.
- Tagged `crew/agent-runner:dev` by `npm run image:build -w apps/agent-runner`.

## Steps

1. Write the reporter with an injectable transport and clock.
2. Write `run.ts`: start or resume the session from the run spec, pump `events()` into the reporter.
3. Write `main.ts`.
4. Write the Dockerfile and the image script.
5. Write the tests below; unit tests use a fake backend and a local HTTP server that can fail on purpose.

## Acceptance

Vitest tests, all passing:

1. `reporter.test.ts`: events arrive at the server in order and complete; batching follows the 50-event and 200 ms rules; `started`, `completed` and `failed` are sent at once; heartbeats come on time when the run is quiet.
2. `retry.test.ts`: the server refuses connections for 3 seconds, then accepts: every event arrives once after deduplication by `local_seq`, in order.
3. `buffer.test.ts`: with a bound of 100 and the server down, the backend is interrupted when the buffer fills, and no event is lost when the server comes back.
4. `stale.test.ts`: a 409 answer stops the backend and the runner exits with code 3.
5. `signal.test.ts`: `SIGTERM` stops the backend and flushes within the grace period.
6. `image.docker.test.ts`: the image builds; in it, `id -u` matches the Sandbox Provider's user, `claude --version` matches the pinned version, and the entry point starts and exits with code 2 when given a run spec whose server is unreachable and a give-up time of 2 seconds.

`npm run check` passes, and the Docker test passes in CI.

## Out of scope

- Any backend other than Claude Code.
- Messages to a running task and approvals (later phases).
- The server side of the report (P1-03 and P1-12).

## Deliverable

One pull request titled `P1-09: Agent Runner and sandbox image`.
