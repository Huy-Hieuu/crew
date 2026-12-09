# P1-11 - Supervisor, first form

Phase: 1.
Wave: 4.
Depends on: P1-03, P1-04.
Can run in parallel with: nothing in Phase 1 at this point.

## Goal

Build the part of the Supervisor that Phase 1 needs: plain code that starts a run the moment a task is ready, and finishes the task the moment its run ends.
Two job handlers on the Durable Runner, nothing else.
Recovery, stall timers and the Chief come in later phases.

## Read first

- [Plan, Phase 1](../../plan.md#phase-1---one-task-end-to-end): acceptance criteria 1 and 7.
- [Design 4.2](../../design.md#42-core-parts-and-front-ends) (core part 3), [4.4 Latency](../../design.md#44-latency) items 1, 2 and 6, and [5.2 Task lifecycle](../../design.md#52-task-lifecycle).
- [Design 8 Failure modes](../../design.md#8-failure-modes-and-recovery): the rows about the provider, the login and the plan's limit, for the outcome mapping.
- `packages/task-service` (P1-03), `packages/durable-runner` (P1-04), and the `SandboxProvider` and `RunSpec` types in `packages/contracts` (P1-01).

## Create

```text
packages/supervisor/package.json        @crew/supervisor
packages/supervisor/src/index.ts
packages/supervisor/src/supervisor.ts   registerSupervisor()
packages/supervisor/src/start-run.ts    the task.start handler
packages/supervisor/src/finish-run.ts   the run.finish handler
packages/supervisor/src/run-files.ts    writes the run spec and tokens for the sandbox
packages/supervisor/src/outcome.ts      ErrorClass to task outcome
packages/supervisor/src/*.test.ts
```

## Interfaces and data shapes

```ts
export function registerSupervisor(deps: {
  runner: DurableRunner
  tasks: TaskService
  sandboxes: SandboxProvider
  config: SupervisorConfig
  now?: () => number
}): void

export interface SupervisorConfig {
  crewId: string
  home: string                       // run files go under <home>/crews/<crew_id>/runs/<run_id>/
  image: string                      // for example 'crew/agent-runner:dev'
  tokenSecret: Uint8Array
  runTokenTtlMs: number              // Phase 1: longer than the longest run; renewal comes in Phase 2
  sandboxUrls: { model: string; sandbox: string }   // as seen from inside the sandbox
  concurrencyCap: number             // from the Crew row
}
```

The `task.start` handler (payload `{ task_id }`):

1. Load the task.
   If it is not `queued`, finish: the job is a repeat.
2. If the task already has a run that has not ended: if the run has a sandbox, finish; if not (a crash after the run was created), continue from step 5 with that run.
3. If the Crew already has `concurrencyCap` runs that have not ended, finish; `run.finish` starts the next task when a slot frees.
4. Create the run with the Task Service (attempt 1, new incarnation).
5. Write the run files: the `RunSpec`, a run token with `aud: 'sandbox'` and one with `aud: 'model'`, all bound to this run and incarnation.
   They are readable by the sandbox user and, where the platform allows it, by no other user.
6. Ensure the bot's volume and start the sandbox; record the sandbox ref on the run.
7. If the sandbox cannot start, end the run with the Task Service (`endRun`) and the error class `sandbox_failed`, which maps to the task outcome `provider_error`.
   If P1-01 did not define that class, add it to `packages/contracts` in this pull request.

The `run.finish` handler (payload `{ run_id }`):

1. Load the run and its task.
2. If the task is not terminal: on a `completed` run, move the task to `completed` with the result, which holds the final summary and the ids of the task's artifacts; on a `failed` run, move the task to `failed` with the outcome from `outcome.ts`.
3. Stop the sandbox; a sandbox that is already missing is fine.
   Phase 1 keeps no linger time; it comes with suspend in Phase 2.
4. Delete the run files.
5. If a queued task is waiting for a slot, enqueue `task.start` for the oldest one.

Both handlers are idempotent: running either one twice, or after a crash at any step, gives the same end state and never starts a second sandbox for the same run.
The hand-off path has no wait in it: the `task.start` job is enqueued in the transaction that creates the task, and the runner starts it on the commit signal.

## Steps

1. Write the run files and the outcome mapping.
2. Write the two handlers and `registerSupervisor`.
3. Write the tests below with a real store, Task Service and Durable Runner, and a fake `SandboxProvider` that records calls and can fail on demand.
   A fake "agent" in the tests reports events through `TaskService.acceptRunReport`, as the Agent Runner would.

## Acceptance

Vitest tests in `packages/supervisor/src/`, all passing:

1. `happy-path.test.ts`: a created task gets one run and one sandbox start; the fake agent reports `started` and `completed`; the task ends `completed` with the result and its artifact ids; the sandbox is stopped and the run files are gone; the consistency check from P1-03 reports no violation.
2. `failure.test.ts`: a reported `failed` with each error class gives the outcome from the mapping; a sandbox that cannot start ends the run and fails the task with the outcome `provider_error`.
3. `idempotent.test.ts`: running `task.start` twice for one task, and `run.finish` twice for one run, gives one run, one sandbox start and one terminal event.
4. `crash.test.ts`: a crash injected after each step of `task.start` (by throwing), followed by the job's retry, ends with exactly one sandbox for the run.
5. `concurrency.test.ts`: with a cap of 2 and 5 tasks, at most 2 runs are active at any time, and all 5 tasks complete.
6. `handoff.test.ts`: from the `task.created` event's `at` to the fake provider's `start` call is under 50 ms at p95 over 100 tasks, with the runner's poll set to 60 seconds.

`npm run check` passes.

## Out of scope

- Heartbeat timers, stall detection, `run.lost`, retries of a run, resume and the reconciler (Phase 2).
- Done checks (Phase 3).
- HTTP, the real Docker provider and the real Agent Runner (P1-12 wires them).

## Deliverable

One pull request titled `P1-11: Supervisor, first form`.
