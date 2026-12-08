# P1-04 - Durable Runner

Phase: 1.
Wave: 3.
Depends on: P1-02.
Can run in parallel with: P1-03, P1-09.

## Goal

Build the Durable Runner: it runs jobs from the job table at least once, with leases, capped retries and delays.
A commit that enqueues a due job wakes it at once; the poll only catches what a crash left behind.
This is the first link of the hand-off time, so it must add almost nothing.

## Read first

- [Design 3.3 Durable execution](../../design.md#33-durable-execution) and [4.4 Latency](../../design.md#44-latency), items 1 and 7.
- [Decision 0003](../../decisions/0003-durable-execution.md).
- `docs/trials/durability.md`: the commit-to-job numbers this runner must stay close to.
- `packages/storage` (P1-02): the `jobs` table access and `onCommit`.

## Create

```text
packages/durable-runner/package.json     @crew/durable-runner
packages/durable-runner/src/index.ts
packages/durable-runner/src/runner.ts    createDurableRunner()
packages/durable-runner/src/backoff.ts
packages/durable-runner/src/*.test.ts
```

## Interfaces and data shapes

```ts
export function createDurableRunner(store: CrewStore, opts: RunnerOptions): DurableRunner

export interface RunnerOptions {
  owner: string            // this process's lease owner id, unique per process start
  concurrency: number      // handlers running at once
  leaseMs: number          // default 30_000
  pollMs: number           // safety-net poll, default 5_000
  now?: () => number
}

export interface DurableRunner {
  register(kind: string, handler: JobHandler, opts?: { maxAttempts?: number; backoff?: { baseMs: number; capMs: number } }): void
  start(): void            // subscribes to store.onCommit and starts the poll
  stop(): Promise<void>    // stops claiming; waits for running handlers; releases nothing (leases expire)
  idle(): Promise<void>    // resolves when no job is due or running; for tests
}

export type JobHandler = (job: Job, ctx: { signal: AbortSignal; extendLease(ms: number): void }) => Promise<void>
```

Behaviour:

- On a commit with `jobsEnqueued > 0` or a `nextJobAt` at or before now, the runner claims due jobs in the same tick, without waiting for the poll.
- A timer is set for the earliest future `run_at`, so a delayed job starts on time without polling.
- A handler that resolves completes the job.
- A handler that throws reschedules the job with exponential backoff and jitter up to the cap; after `maxAttempts` the job is marked failed (`fail()`) with its last error.
  The Phase 2 dead-letter list builds on this.
- A job whose kind has no handler is failed at once with a clear error.
- A handler that runs longer than its lease must call `extendLease`; a lost lease aborts `signal`.
- The runner never runs one job twice at the same time in one process, and leases keep two processes apart.

## Steps

1. Write the runner and the backoff.
2. Write the tests below with a temporary store and a controllable clock where needed.
3. Add a small benchmark test that measures commit-to-start over 1,000 jobs and prints p50, p95 and p99.

## Acceptance

Vitest tests in `packages/durable-runner/src/`, all passing:

1. `signal.test.ts`: with `pollMs` set to 60 seconds, a job enqueued in a committed transaction starts within 50 ms.
2. `delay.test.ts`: a job with `run_at` 200 ms ahead starts between 200 and 300 ms later, with the poll off.
3. `retry.test.ts`: a handler that fails twice then succeeds runs three times with growing delays; a handler that always fails stops at `maxAttempts` and the job is failed with its error.
4. `crash.test.ts`: a runner that stops without completing a job (simulated crash) leaves the job claimable after its lease expires, and a second runner completes it; the handler ran at least once and the job is completed exactly once.
5. `two-runners.test.ts`: two runners on the same store, 500 jobs: every job completes once, and no job is running in both at the same time.
6. `unknown-kind.test.ts`: a job of an unregistered kind is failed and does not block others.
7. `latency.bench.test.ts`: prints the commit-to-start percentiles; p95 is at most the value measured in `docs/trials/durability.md` for the chosen driver times two.

`npm run check` passes.

## Out of scope

- The handlers themselves (P1-11).
- Schedules (cron), the dead-letter list and its view, and the reconciler (Phase 2 and Phase 5).

## Deliverable

One pull request titled `P1-04: Durable Runner`.
