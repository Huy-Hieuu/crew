# P1-03 - Task Service

Phase: 1.
Wave: 3.
Depends on: P1-02.
Can run in parallel with: P1-04, P1-09.

## Goal

Build the Task Service: the single write path for Crews, bots, tasks, runs, events and artifacts in Phase 1.
Every state change is one transaction that appends its event, updates its row and enqueues any follow-up job.
Also build the consistency check behind Phase 1 acceptance criterion 3.

## Read first

- [Plan, Phase 1](../../plan.md#phase-1---one-task-end-to-end), acceptance criteria 1, 3 and 6.
- [Design 4.2](../../design.md#42-core-parts-and-front-ends) (core part 2) and [4.3 Rules that hold everywhere](../../design.md#43-rules-that-hold-everywhere), rules 1 to 4.
- [Design 5.2 Task lifecycle](../../design.md#52-task-lifecycle), [6.1](../../design.md#61-the-task-contract) and [6.2](../../design.md#62-the-event-envelope).
- `packages/contracts` (P1-01) and `packages/storage` (P1-02).

## Create

```text
packages/task-service/package.json      @crew/task-service
packages/task-service/src/index.ts
packages/task-service/src/service.ts    createTaskService()
packages/task-service/src/runs.ts       run creation and the run event report
packages/task-service/src/tools.ts      tool call records
packages/task-service/src/consistency.ts
packages/task-service/src/*.test.ts
```

## Interfaces and data shapes

```ts
export function createTaskService(store: CrewStore, opts: { now?: () => number; newId?: (prefix: string) => string }): TaskService

export interface TaskService {
  // Setup. Each appends its own event (crew.created, bot.created).
  ensureCrew(input: NewCrew): Crew
  ensureBot(input: NewBot): Bot

  // Owner commands. Idempotent on idempotencyKey: a repeat returns the first task and writes nothing.
  // Appends task.created and enqueues the job { kind: 'task.start', payload: { task_id }, dedupe_key: 'task.start:' + id }.
  // Phase 1 tasks have no dependencies, so a new task is ready at once.
  createTask(input: NewTask, actor: Actor, idempotencyKey: string): Task

  // The only way a task changes state. Refuses an edge that design 5.2 does not allow,
  // and refuses any change to a terminal task. Appends task.state_changed.
  transitionTask(taskId: string, to: TaskState, detail: { waitingOn?: WaitingOn; outcome?: Outcome; result?: Result }, actor: Actor): Task

  // Creates the next attempt with a new random incarnation. Appends run.created.
  createRun(taskId: string, backend: string): Run
  setRunSandbox(runId: string, sandboxRef: string): void
  // Ends a run from the server side, for example when its sandbox cannot start.
  // Appends run.ended with the error class and enqueues run.finish, like a reported end.
  endRun(runId: string, end: { errorClass: ErrorClass }, actor: Actor): void

  // The Agent Runner's report (POST /runs/{run}/events), after the caller checked the run token.
  acceptRunReport(runId: string, report: RunEventReport): ReportResult

  // Tool Gateway records (design 7.2: a call is recorded before it is forwarded and again when it returns).
  recordToolCall(runId: string, call: ToolCallRecord): void
  recordToolReturn(runId: string, ret: ToolReturnRecord): void

  // Artifact Store, Phase 1 form: bytes to a file, then row and artifact.stored event in one transaction.
  storeArtifact(input: { taskId: string; runId: string; name: string; mediaType: string; bytes: Uint8Array; trust: TrustLabel }): Artifact

  // Reads
  getTask(id: string): TaskView | null      // task, runs, events, artifacts
  listTasks(q: { before?: string; limit: number }): Task[]
  eventsAfter(seq: number, limit: number): Event[]
}

export type ReportResult =
  | { status: 'accepted'; accepted: number; duplicates: number }
  | { status: 'stale_incarnation' }    // the HTTP layer answers 409
  | { status: 'run_ended' }            // the HTTP layer answers 410

export function checkConsistency(store: CrewStore): ConsistencyReport   // { ok: boolean; violations: Violation[] }
```

The run event report, per event in the batch (shapes from the contracts):

| Reported `RunEvent` | Event appended | Row changes in the same transaction |
| --- | --- | --- |
| `started` | `run.started` | run `starting` to `running`; task `queued` to `running` |
| `output` | `run.output` | none |
| `usage` | `run.usage` | run `usage` totals increase |
| `completed` | `run.ended` with the result | run to `ended`; enqueue `run.finish` |
| `failed` | `run.ended` with the error class | run to `ended`; enqueue `run.finish` |
| `tool_call`, `tool_result`, `turn_ended` | none | none; the Tool Gateway's own records are the facts ([design 4.3](../../design.md#43-rules-that-hold-everywhere), rule 4) |
| `approval_request` | none | none; refused in Phase 1, approvals come in Phase 4 |

- Every report, even an empty batch, sets the run's `last_heartbeat_at`; heartbeats are not events ([design 6.2](../../design.md#62-the-event-envelope)).
- Each reported event's idempotency key is `<run_id>:<incarnation>:<local_seq>`, so a repeated batch appends nothing new.
- A report whose incarnation is not the run's current one changes nothing.
- The `run.finish` job is enqueued with the dedupe key `run.finish:<run_id>`.

The consistency check, used by tests now and by the reconciler in Phase 2:

- Event `seq` values have no gap.
- Folding each task's `task.created` and `task.state_changed` events gives exactly the task's `state`, `waiting_on` and `outcome`.
- Folding each run's events gives exactly the run's `state` and `usage`.
- Every artifact row has an `artifact.stored` event and a file whose hash matches.
- No terminal task has more than one event that made it terminal.
- Every unfinished task has a live owner: a `task.start` job, or a run that is not `ended`.

## Steps

1. Write the service on top of `CrewStore.transact`, one transaction per method.
2. Use `TASK_TRANSITIONS` from `@crew/contracts`; never copy the graph.
3. Write the consistency check.
4. Write the tests below, using a temporary home directory.

## Acceptance

Vitest tests in `packages/task-service/src/`, all passing:

1. `create-task.test.ts`: a task is created with its event and its `task.start` job in one commit; the same idempotency key twice gives one task, one event and one job.
2. `transitions.test.ts`: every edge of design 5.2 is allowed and every other edge is refused; a terminal task refuses every change; each change appends exactly one event.
3. `run-report.test.ts`: a full report (`started`, `output`, `usage`, `completed`) moves the run and the task as in the table and enqueues one `run.finish`; the same batch sent twice adds nothing; a stale incarnation changes nothing; an empty batch moves only `last_heartbeat_at`.
4. `tool-records.test.ts`: a call and its return each append one event, with the payload fields the contracts define.
5. `artifacts.test.ts`: a stored artifact has its file, its row and its event.
6. `consistency.test.ts`: after a scripted full task, the check reports no violation; for each kind of violation above, damaging the database directly (outside the service) makes the check report it.
7. `rollback.test.ts`: a failure injected inside each method leaves no partial write.

`npm run check` passes.

## Out of scope

- Starting runs and reacting to `run.finish` (P1-11).
- HTTP and run token checks (P1-12).
- Subtasks, dependencies, approvals, messages and memory.

## Deliverable

One pull request titled `P1-03: Task Service`.
