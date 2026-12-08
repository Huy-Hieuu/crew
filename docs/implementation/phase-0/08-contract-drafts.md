# P0-08 - Contract drafts

Phase: 0.
Wave: 4.
Depends on: P0-02, P0-04, P0-05.
Can run in parallel with: nothing in Phase 0; P0-06 and P0-07 may still be open.

## Goal

Write the first drafts of the Task contract, the Event envelope and the Execution Backend interface, using what the durability and backend trials learned.
These drafts are the starting point for the contract files of Phase 1 (P1-01).
They are documents, not product code.

## Read first

- [Plan, Phase 0](../../plan.md#phase-0---prove-the-risky-assumptions): "First drafts of the Task contract, the Event envelope and the Execution Backend interface".
- [Design 5 Data model](../../design.md#5-data-model), [6.1 The Task contract](../../design.md#61-the-task-contract), [6.2 The Event envelope](../../design.md#62-the-event-envelope), [6.3 The Execution Backend interface](../../design.md#63-the-execution-backend-interface) and [6.10 The Crew API](../../design.md#610-the-crew-api).
- [Design 7.2 Failure and recovery](../../design.md#72-failure-and-recovery): the records Phase 2 will need.
- `docs/trials/durability.md`, `docs/trials/backend-claude-code.md` and `docs/trials/backend-codex.md`, with their event samples.

## Create

```text
docs/contracts/README.md                     what each draft is, what changed from the design and why
docs/contracts/task.schema.json              JSON Schema (draft 2020-12) for the Task contract
docs/contracts/event.schema.json             JSON Schema for the Event envelope, with the payload of each event type Phase 1 uses
docs/contracts/run-event-report.schema.json  JSON Schema for the body of POST /runs/{run}/events
docs/contracts/execution-backend.ts          the Execution Backend interface and its types
docs/contracts/examples/                     one valid example JSON file per schema, and one invalid one
trials/contract-drafts/package.json          @crew-trial/contract-drafts, script: trial
trials/contract-drafts/src/trial.ts          validates every example against its schema
```

## What the drafts must settle

Start from the design and change it only where a trial showed a reason, and list every change in `docs/contracts/README.md`.
These are the points the design leaves open:

1. **Event time.**
   The design's envelope has no time field, but every latency measure is computed from events.
   Add `at`, the commit time as an ISO 8601 string with milliseconds.
2. **An event for every row change.**
   Rule 2 of [design 4.3](../../design.md#43-rules-that-hold-everywhere) says a row can be rebuilt from its events.
   Check that each Phase 1 row change has an event type, and propose the missing ones, for example `crew.created`, `run.created` and `artifact.stored`.
3. **Tool call records.**
   [Design 7.2](../../design.md#72-failure-and-recovery) needs a recorded call and a recorded return for each outward call.
   Decide whether the return is a second event type (for example `run.tool_returned`) or a second `run.tool_called` with a phase field, and give the payload of each.
4. **Usage.**
   Decide what `tokens` counts in the `usage` run event, so the backend's count and the LLM Gateway's count can be compared (input, output, cache read, cache write, and every model the CLI used).
   Use the usage fields the backend trials found.
5. **Capabilities.**
   Define `Capabilities` from what the trials found, for example `resume`, `interrupt`, `approvals` (by callback, at the gateway, or none), `usage` (from events, at the gateway, or none) and `messages`.
6. **The normalized event stream.**
   Map each CLI's event types onto `RunEvent`, in two tables (Claude Code and Codex), and adjust `RunEvent` where a real event has no home.
7. **`ErrorClass`.**
   List the error classes the trials saw (for example the plan's limit reached, a login that expired, a provider error, a rate limit, a malformed request) and how each maps to the task outcomes of [design 5.2](../../design.md#52-task-lifecycle).
8. **`RunSpec` and `SessionRef`.**
   Define what the Agent Runner needs to start or resume a session, and what identifies a session on a bot's volume.
9. **The run event report.**
   Define the body of `POST /runs/{run}/events`: the incarnation token, and a batch of events, each with a per-run sequence number used as its idempotency key.
   An empty batch is a heartbeat.

## Steps

1. Read the trial notes and samples and write down, per point above, what they show.
2. Write the schemas and the TypeScript file.
3. Write one valid and one invalid example per schema, the invalid one breaking a rule the schema must catch.
4. Write the trial script that validates the examples with Ajv and prints a line per example.
5. Write `docs/contracts/README.md`.

## Acceptance

1. `npm run trial -w trials/contract-drafts` prints `PASS` for every valid example accepted and every invalid example refused, and `RESULT: PASS`.
2. The trial script imports the types from `docs/contracts/execution-backend.ts`, so `npm run typecheck` checks that file, and it passes.
3. `docs/contracts/README.md` lists every difference from the design, each with its reason and the trial note it comes from.
4. `npm run check` passes.

## Out of scope

- The OpenAPI file for the Crew API (P1-01).
- Freezing anything: these are drafts and the plan freezes nothing in Phase 0.
- Editing the design.
  A difference is listed in `docs/contracts/README.md`; P0-09 decides whether the design text changes.

## Deliverable

One pull request titled `P0-08: Contract drafts`.
