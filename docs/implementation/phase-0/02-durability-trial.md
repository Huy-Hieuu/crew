# P0-02 - Durability trial

Phase: 0.
Wave: 2.
Depends on: P0-01.
Can run in parallel with: P0-03, P0-07.

## Goal

Prove or disprove that the durable execution design works on SQLite: an append-only event log, explicit state machines and a job table in one database file, driven by a commit signal with a poll only as a safety net.
Measure how many concurrent runs one writer serves, and how long a committed job waits before it starts.
Choose the SQLite driver.

## Read first

- [Plan, Phase 0](../../plan.md#phase-0---prove-the-risky-assumptions): the durability trial and acceptance criteria 1 to 3.
- [Design 3.3 Durable execution](../../design.md#33-durable-execution) and [3.12 Storage](../../design.md#312-storage).
- [Design 4.3 Rules that hold everywhere](../../design.md#43-rules-that-hold-everywhere) and [4.4 Latency](../../design.md#44-latency).
- [Design 5.2 Task lifecycle](../../design.md#52-task-lifecycle) and [6.2 The Event envelope](../../design.md#62-the-event-envelope).
- [Decision 0003](../../decisions/0003-durable-execution.md) and [decision 0014](../../decisions/0014-storage.md).

## Create

```text
trials/durability/package.json         @crew-trial/durability, scripts: trial, trial:faults, trial:load
trials/durability/src/schema.ts        the trial tables
trials/durability/src/db.ts            one small interface over two drivers
trials/durability/src/machine.ts       transition(): event, row and job in one transaction
trials/durability/src/runner.ts        job claim with a lease, commit signal, poll safety net
trials/durability/src/worker.ts        a process that runs tasks; the fault script kills it
trials/durability/src/faults.ts        the fault script
trials/durability/src/load.ts          the load script
trials/durability/src/invariants.ts    the checks run after the fault script
trials/durability/src/trial.ts         runs faults and load on both drivers and prints the verdict
docs/trials/durability.md              the note
```

## Interfaces and data shapes

The trial tables, one database file:

```sql
CREATE TABLE task  (id TEXT PRIMARY KEY, state TEXT NOT NULL, waiting_on TEXT, version INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE event (seq INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL, type TEXT NOT NULL,
                    payload TEXT NOT NULL, idempotency_key TEXT UNIQUE, at INTEGER NOT NULL);
CREATE TABLE job   (id INTEGER PRIMARY KEY, kind TEXT NOT NULL, payload TEXT NOT NULL, run_at INTEGER NOT NULL,
                    attempts INTEGER NOT NULL DEFAULT 0, lease_owner TEXT, lease_until INTEGER, dedupe_key TEXT UNIQUE);
```

The one write path, the same for every transition:

```ts
// One transaction: check the transition is allowed, append the event, update the row, enqueue the follow-up job.
// A repeated idempotencyKey returns the first result and writes nothing.
function transition(db: Db, taskId: string, to: State, opts: { waitingOn?: string; job?: NewJob; idempotencyKey: string }): void
```

The trial task: `queued -> running -> waiting (timer) -> running -> completed`.
Each step is a job handler; every handler is idempotent.
The wait is a timer job with `run_at` in the future.

Two drivers behind the same `Db` interface: Node's built-in `node:sqlite` and `better-sqlite3`.
Both run with `journal_mode=WAL`, `busy_timeout`, and `synchronous` set once to `FULL` and once to `NORMAL` in the load measure.

## Steps

1. Build the tables, `transition()`, and the job runner.
   The runner claims a due job with `UPDATE ... SET lease_owner, lease_until WHERE id = ? AND (lease_until IS NULL OR lease_until < now)` inside a transaction, runs the handler, then deletes the job or reschedules it with a capped backoff.
   A commit that enqueues a job due now signals the runner in the same process; the poll runs every few seconds only to catch what a crash left behind.
2. Make time controllable: every component reads the clock from one function that adds an offset from an environment variable, so the fault script can jump time forward to fire a long wait.
3. Fault script (`npm run trial:faults -w trials/durability`):
   - start the worker as a child process with a few hundred tasks;
   - kill it with `SIGKILL` at random moments, many times, and start it again each time;
   - let tasks enter a long wait (hours of trial time), stop the worker, start a second version of the handlers (for example one that writes an extra payload field), jump the clock past the wait, and continue;
   - run until every task is terminal, then run the invariant checks.
4. Invariant checks, each printed as `PASS` or `FAIL`:
   - every task reaches `completed` exactly once, and no terminal state is written twice;
   - the event `seq` values have no gap and no duplicate;
   - folding each task's events gives exactly the task row ([design 4.3 rule 2](../../design.md#43-rules-that-hold-everywhere));
   - every state change in the rows has its event (no row change without an event);
   - no unfinished task is without a live owner: every non-terminal task has a job or a timer;
   - no duplicate effect: a counter table written by an idempotent handler matches one write per step.
5. Load script (`npm run trial:load -w trials/durability`):
   - one writer process serves an HTTP endpoint that accepts event batches, like `POST /runs/{run}/events` in [design 6.10](../../design.md#610-the-crew-api);
   - simulated runs post batches at a fixed rate (state the rate and batch size in the note) at 10, 50, 100, 200 and 500 concurrent runs;
   - report accepted events per second and the p50, p95 and p99 time from request to commit, per level and per `synchronous` setting;
   - measure the time from the commit of a transaction that enqueues a due job to the start of its handler, with the commit signal and with the poll alone, as p50, p95 and p99 over at least 1,000 jobs.
6. Run everything on both drivers and choose one.
   Prefer `node:sqlite` if it passes and its numbers are close, because it adds no native dependency; otherwise choose `better-sqlite3`.
   State the reason in the note.
7. Write `docs/trials/durability.md` (see Deliverable).

## Acceptance

1. `npm run trial -w trials/durability` prints one `PASS` or `FAIL` line per invariant and per driver, the load table, and `RESULT: PASS` or `RESULT: FAIL`.
2. The fault script runs at least 200 kills per driver, and the note records the exact count.
3. A deliberately broken write path (temporarily appending the event in a second transaction) makes at least one invariant print `FAIL`.
   Show it in the pull request and do not commit the break.
4. The note names the chosen driver and the measured numbers that P0-09 uses to fix the Phase 1 latency targets.
5. `npm run check` passes.

## If it fails

The fallback is the same tables in Postgres with a Postgres job queue, and the project owner decides it ([plan, Phase 0, acceptance criterion 2](../../plan.md#phase-0---prove-the-risky-assumptions)).
Write the failing output into the note, stop, and report that the owner must decide.

## Out of scope

- Product code, the real schema, and any API beyond the load endpoint.
- Postgres.
- Multiple writer processes.

## Deliverable

One pull request titled `P0-02: Durability trial` with the trial code and `docs/trials/durability.md`.
The note holds: the machine, Node, SQLite and driver versions; the commands; the full script output; the timings table; the chosen driver and why; and the verdict.
