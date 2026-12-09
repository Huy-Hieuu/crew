# P1-12 - Crew server and Crew API

Phase: 1.
Wave: 5.
Depends on: P1-05, P1-06, P1-07, P1-09, P1-10, P1-11.
Can run in parallel with: nothing in Phase 1 at this point.
Needs: Docker.

## Goal

Build the Crew server: one process that wires every Phase 1 component together, serves the Phase 1 Crew API, and starts with one command once the owner has signed in to Claude Code.
It needs no database service and no API key.

## Read first

- [Plan, Phase 1](../../plan.md#phase-1---one-task-end-to-end): the deliverable "a stack that starts with one command" and acceptance criteria 1 to 7.
- [Design 4.2](../../design.md#42-core-parts-and-front-ends): in the MVP, the six core parts are modules of one server process.
- [Design 6.10 The Crew API](../../design.md#610-the-crew-api) and [10 Observability](../../design.md#10-observability): the event stream is always served from the Event table.
- [Design 4.4 Latency](../../design.md#44-latency): hand-off time and tool overhead.
- `packages/contracts/openapi/crew-api.yaml` (P1-01) and every Phase 1 package.
- `docs/trials/backend-harness.md`: which host addresses the gateway listeners bind to so the relay can reach them.

## Create

```text
apps/server/package.json         @crew/server; scripts: start, login:claude
apps/server/src/main.ts          `serve` command: config, bootstrap, start, graceful stop
apps/server/src/config.ts        configuration from the environment, with defaults
apps/server/src/bootstrap.ts     server secret, default Crew, default bot
apps/server/src/wire.ts          builds every component and connects the interfaces
apps/server/src/api/             owner listener: routes of the OpenAPI file
apps/server/src/sandbox-api/     sandbox listener: /mcp and /runs/{run}/events
apps/server/src/measures.ts      hand-off time and tool overhead for GET /tasks/{task}
apps/server/src/*.test.ts
apps/server/src/server.docker.test.ts
```

Add `apps/server` to the root `workspaces` list, and add the root script `"start": "npm run start -w apps/server"`.

## Interfaces and data shapes

Configuration (environment variables):

| Variable | Default | Meaning |
| --- | --- | --- |
| `CREW_HOME` | `~/.crew` | The home directory: Crews, run files, the server secret, the login directory |
| `CREW_API_PORT` | `4400` | Owner listener, bound to `127.0.0.1` only |
| `CREW_SANDBOX_PORT` | `4401` | Sandbox listener: the Tool Gateway at `/mcp` and `POST /runs/{run}/events` |
| `CREW_MODEL_PORT` | `4402` | Model Gateway listener |
| `CREW_ANTHROPIC_UPSTREAM` | `https://api.anthropic.com` | Tests point it at the stand-in model |
| `CREW_IMAGE` | `crew/agent-runner:dev` | The sandbox image |
| `CREW_BOT_MODEL` | the model named in the trial note | The default bot's model |

- The two sandbox-facing listeners bind only where the relay of the network recipe reaches them, never on a public interface.
- The owner listener has no sign-in in Phase 1: it serves one local owner on loopback only ([plan, Phase 1](../../plan.md#phase-1---one-task-end-to-end), out of scope: more than one local owner; Console sign-in is Phase 3).

Bootstrap, idempotent at every start:

- `<home>/server-secret`: 32 random bytes, file mode `0600`, created once; the run token secret.
- The Crew `crew_local` and one Agent Bot `bot_research` (backend `claude-code`, model from `CREW_BOT_MODEL`), each created through the Task Service with its event.
- The sandbox network through the Sandbox Provider.

Wiring:

| Interface | Connected to |
| --- | --- |
| Tool Gateway `ToolCallRecorder` | `TaskService.recordToolCall` and `recordToolReturn` |
| Tool Gateway `ArtifactSink` | `TaskService.storeArtifact`, for the run's task |
| Model Gateway `CallSink` | the `model_calls` table, in its own transaction |
| `store.onCommit` | the Durable Runner and the event stream |
| Durable Runner | the Supervisor's handlers |

Routes are exactly those of `crew-api.yaml`.
Request bodies are checked with the contract validators, and errors are JSON `{ "error": { "code": "...", "message": "..." } }`.

- `POST /crews/{crew}/tasks` needs an `Idempotency-Key` header; the same key returns the first task with status 200 instead of 201.
- `GET /crews/{crew}/events?after={seq}` returns a JSON page.
  With `Accept: text/event-stream` it returns a stream: each event is sent with `id: <seq>`; a client that reconnects with `Last-Event-ID` resumes after it; a comment line is sent every 15 seconds.
  Each commit signal only triggers a read of the Event table; the stream never holds a second copy.
- `POST /runs/{run}/events` checks the run token (`aud: 'sandbox'`) and that its `run_id` matches the path, then calls `acceptRunReport`, and answers 200, 401, 403, 409 (stale incarnation) or 410 (run ended).
- `GET /tasks/{task}` returns the task with its runs, events, artifacts and measures:
  `handoff_ms` is the first `model_calls.started_at` of the task's run minus the `at` of its `task.created` event (a Phase 1 task is ready when it is created);
  each tool call's `overhead_ms` is `forwarded_at - received_at` from its `run.tool_called` event.

One command:

- `npm start` checks that Docker answers, builds the image if it is missing, checks that the login directory exists, and starts the server.
  If the login directory is missing, it prints the one command to sign in and exits with a non-zero code.
- `npm run login:claude -w apps/server` runs the sign-in procedure from `docs/trials/backend-claude-code.md`: the sandbox image, interactive, with the login directory mounted, running Claude Code's own sign-in.
- `SIGINT` and `SIGTERM` stop the runner, close the listeners and close the store.

## Steps

1. Write the configuration, bootstrap and wiring.
2. Write the owner routes and the sandbox routes.
3. Write `measures.ts`.
4. Write the API tests with the real store and services, a fake Sandbox Provider and a fake agent that reports through `POST /runs/{run}/events` over HTTP.
5. Write the Docker smoke test with the real provider, the real image and the stand-in model from `@crew/testkit`.

## Acceptance

Vitest tests, all passing:

1. `api-tasks.test.ts`: create, repeat with the same key, read and list a task; a body that fails the schema gets 400 with the validator's message; an unknown Crew gets 404.
2. `api-events.test.ts`: paging with `after`; the stream sends events as they commit, and a client that reconnects with `Last-Event-ID` receives every later event once and in order.
3. `api-report.test.ts`: a report without a token, with a token for another run, with an `aud: 'model'` token, and with a stale incarnation get 401, 403, 401 and 409; a good report is accepted.
4. `measures.test.ts`: from a scripted set of events and usage rows, the hand-off time and tool overheads are computed exactly.
5. `bootstrap.test.ts`: starting twice creates one secret file with mode `0600`, one Crew and one bot.
6. `server.docker.test.ts`: with Docker and the stand-in model, one task created through the API reaches `completed` with the artifact `comparison.md` and a result, and the sandbox is gone afterwards.

`npm run check` passes, and the Docker test passes in CI.

## Out of scope

- Every Crew API call of later phases: goals, messages, approvals, bots, peers and cancel.
- Owner sign-in to the API (Phase 3).
- The Console (P1-13) and the full end-to-end acceptance test (P1-14).

## Deliverable

One pull request titled `P1-12: Crew server and Crew API`.
