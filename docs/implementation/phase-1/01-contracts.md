# P1-01 - Contracts and run tokens

Phase: 1.
Wave: 1.
Depends on: P0-09.
Can run in parallel with: P1-10.

## Goal

Turn the Phase 0 contract drafts into the contract files of Phase 1: JSON Schemas for the six Phase 1 entities and the run event report, an OpenAPI file for the Phase 1 calls of the Crew API, TypeScript types generated from them, validators, and the two TypeScript interfaces (Execution Backend and Sandbox Provider).
Also build the run token that the two gateways check.
Every later Phase 1 task imports from here.

## Read first

- [Plan, Phase 1](../../plan.md#phase-1---one-task-end-to-end): the contracts are provisional in this phase.
- [Design 5.1 Entities](../../design.md#51-entities), [5.2 Task lifecycle](../../design.md#52-task-lifecycle), [6.1](../../design.md#61-the-task-contract), [6.2](../../design.md#62-the-event-envelope), [6.3](../../design.md#63-the-execution-backend-interface), [6.4](../../design.md#64-the-sandbox-provider-interface) and [6.10](../../design.md#610-the-crew-api).
- [Design 9.2 Credential isolation](../../design.md#92-credential-isolation): the run token.
- [Decision 0012](../../decisions/0012-language.md): the contract files are the source of the shared types.
- `docs/contracts/` (from P0-08) and `docs/trials/phase-0-exit.md` (from P0-09).

## Create

```text
packages/contracts/package.json             @crew/contracts; scripts: generate
packages/contracts/schemas/crew.schema.json
packages/contracts/schemas/bot.schema.json
packages/contracts/schemas/task.schema.json
packages/contracts/schemas/run.schema.json
packages/contracts/schemas/event.schema.json
packages/contracts/schemas/artifact.schema.json
packages/contracts/schemas/run-event-report.schema.json
packages/contracts/openapi/crew-api.yaml     OpenAPI 3.1, refers to the schemas above
packages/contracts/src/generated/            types generated from the schemas; never edited by hand
packages/contracts/src/validate.ts           Ajv (draft 2020-12) validators, compiled once
packages/contracts/src/execution-backend.ts  the Execution Backend interface and its types
packages/contracts/src/sandbox-provider.ts   the Sandbox Provider interface and its types
packages/contracts/src/task-lifecycle.ts     the allowed task transitions as data
packages/contracts/src/index.ts
packages/contracts/scripts/generate.ts       json-schema-to-typescript over schemas/
packages/run-token/package.json              @crew/run-token
packages/run-token/src/index.ts
```

## Interfaces and data shapes

Start from `docs/contracts/` and keep its decisions.
Where this brief and the drafts differ, the drafts win, and the pull request says so.

Phase 1 event types (the minimum set; the drafts may name them differently):
`crew.created`, `bot.created`, `task.created`, `task.state_changed`, `run.created`, `run.started`, `run.output`, `run.usage`, `run.tool_called`, `run.tool_returned`, `run.ended`, `artifact.stored`.
The envelope is the one in [design 6.2](../../design.md#62-the-event-envelope) plus `at`.
`actor.kind` is one of `owner`, `supervisor`, `bot`, `tool_gateway`, `model_gateway` or `system`.

The Task schema is [design 6.1](../../design.md#61-the-task-contract) plus `trace_id`, `created_at` and `updated_at`.
`state`, `waiting_on` and `outcome` use the exact value lists of [design 5.2](../../design.md#52-task-lifecycle).

`task-lifecycle.ts` holds the transition graph of design 5.2 as data, so the Task Service and tests share one copy:

```ts
export const TASK_TRANSITIONS: Readonly<Record<TaskState, readonly TaskState[]>>
export function isTerminal(state: TaskState): boolean
```

The two interfaces are those of [design 6.3](../../design.md#63-the-execution-backend-interface) and [6.4](../../design.md#64-the-sandbox-provider-interface), with the types the drafts defined: `Capabilities`, `RunSpec`, `SessionRef`, `InboxMessage`, `RunEvent`, `Result`, `ErrorClass`, `Action`, `SandboxSpec`, `SandboxRef` and `VolumeRef`.

`crew-api.yaml` describes exactly these calls:

| Call | Listener | Purpose |
| --- | --- | --- |
| `POST /crews/{crew}/tasks` | owner, loopback | Create a task by hand, assigned to a bot. Requires an `Idempotency-Key` header. |
| `GET /crews/{crew}/tasks` | owner | List tasks, newest first, with a cursor. |
| `GET /tasks/{task}` | owner | One task with its runs, events, artifacts and measures. |
| `GET /crews/{crew}/events?after={seq}` | owner | Events after a sequence number: a JSON page, or a server-sent event stream when the client asks for `text/event-stream`. |
| `GET /artifacts/{artifact}/content` | owner | The artifact's bytes with its media type. |
| `POST /runs/{run}/events` | sandbox | The Agent Runner's event report, with a run token. |

`POST /crews/{crew}/tasks` is a Phase 1 call that [design 6.10](../../design.md#610-the-crew-api) does not list: in Phase 1 the owner creates tasks by hand, because the Chief does not exist yet.
Record it in the OpenAPI description as provisional.

The measures object on `GET /tasks/{task}`:

```json
{ "handoff_ms": 812, "tool_calls": [{ "call_id": "c1", "tool": "web.fetch", "overhead_ms": 3 }] }
```

Run tokens (`@crew/run-token`):

```ts
export interface RunTokenClaims { crew_id: string; run_id: string; incarnation: string; aud: 'model' | 'sandbox'; exp: number }
export function issueRunToken(secret: Uint8Array, claims: RunTokenClaims): string
export function verifyRunToken(secret: Uint8Array, token: string, expect: { aud: 'model' | 'sandbox'; now: number }):
  { ok: true; claims: RunTokenClaims } | { ok: false; reason: 'malformed' | 'bad_signature' | 'expired' | 'wrong_audience' }
```

Format: `crt1.<base64url(JSON claims)>.<base64url(HMAC-SHA256(secret, "crt1." + payload))>`.
The secret is at least 32 bytes; the signature check uses `crypto.timingSafeEqual`.
`aud: 'sandbox'` is for the sandbox listener, which serves both the Tool Gateway and the run event report.

## Steps

1. Write the schemas from the drafts, then the OpenAPI file.
2. Write `scripts/generate.ts` and generate the types.
3. Write the validators and the lifecycle data.
4. Copy the two interfaces from the drafts into `src/` and import the generated types where they overlap.
5. Build `@crew/run-token`.
6. Write the tests below.

## Acceptance

Vitest tests, all passing:

1. `packages/contracts/src/schemas.test.ts`: every example from `docs/contracts/examples/` validates or fails as expected, and a task with a `state` outside design 5.2 fails.
2. `packages/contracts/src/generated.test.ts`: generating the types again gives byte-identical files (the generated code is up to date).
3. `packages/contracts/src/openapi.test.ts`: the OpenAPI file parses, is valid OpenAPI 3.1, and every `$ref` resolves.
4. `packages/contracts/src/task-lifecycle.test.ts`: the graph equals design 5.2 edge by edge, and no edge leaves a terminal state.
5. `packages/run-token/src/index.test.ts`: a token round-trips; a changed payload, a changed signature, a wrong secret, a wrong audience and an expired token each fail with the right reason.

`npm run check` passes.

## Out of scope

- Storage, services and any HTTP server.
- Contract parts of later phases: approvals, the Chief's tools, peers and workflows.
- Freezing: these contracts are provisional until Phase 3.

## Deliverable

One pull request titled `P1-01: Contracts and run tokens`.
