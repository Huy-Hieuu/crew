# P1-02 - Storage

Phase: 1.
Wave: 2.
Depends on: P1-01.
Can run in parallel with: P1-05, P1-06, P1-07, P1-08.

## Goal

Build the one storage interface every component uses: a Crew's data directory, its SQLite database with the Phase 1 tables and the job table, typed table access inside transactions, artifact files addressed by hash, and a commit signal.
Storage holds no business rule; the Task Service (P1-03) and the Durable Runner (P1-04) own those.

## Read first

- [Design 3.12 Storage](../../design.md#312-storage) and [decision 0014](../../decisions/0014-storage.md).
- [Design 5.1 Entities](../../design.md#51-entities) and [6.2 The Event envelope](../../design.md#62-the-event-envelope).
- [Decision 0003](../../decisions/0003-durable-execution.md): the job table.
- `docs/trials/durability.md`: the chosen SQLite driver and its settings.
- `packages/contracts` (from P1-01).

## Create

```text
packages/storage/package.json           @crew/storage
packages/storage/src/index.ts
packages/storage/src/open.ts            openCrewStore()
packages/storage/src/migrations/        numbered SQL migrations; 0001 creates the Phase 1 tables
packages/storage/src/tables/*.ts        typed access, one file per table
packages/storage/src/artifacts.ts       artifact files by hash
packages/storage/src/*.test.ts
```

## Interfaces and data shapes

Data directory layout, under a home directory (`CREW_HOME`, default `~/.crew`):

```text
<home>/crews/<crew_id>/crew.db
<home>/crews/<crew_id>/artifacts/<first 2 hex of sha256>/<sha256>
```

```ts
export function openCrewStore(opts: { home: string; crewId: string; now?: () => number }): CrewStore

export interface CrewStore {
  readonly crewId: string
  // One SQLite transaction (BEGIN IMMEDIATE). Synchronous, because the driver is.
  // Listeners run after the commit, never inside it, and never when the transaction rolls back.
  transact<T>(fn: (tx: Tx) => T): T
  read<T>(fn: (r: ReadTx) => T): T
  onCommit(listener: (c: CommitSummary) => void): () => void
  artifacts: ArtifactFiles
  close(): void
}

export interface CommitSummary { firstSeq: number | null; lastSeq: number | null; jobsEnqueued: number; nextJobAt: number | null }

export interface Tx extends ReadTx {
  crews: { insert(row: CrewRow): void }
  bots: { insert(row: BotRow): void; update(id: string, patch: Partial<BotRow>): void }
  tasks: { insert(row: TaskRow): void; update(id: string, patch: Partial<TaskRow>): void }
  runs: { insert(row: RunRow): void; update(id: string, patch: Partial<RunRow>): void }
  events: { append(e: NewEvent): { seq: number; duplicate: boolean } }   // duplicate when the idempotency_key exists
  artifacts: { insert(row: ArtifactRow): void }
  jobs: {
    enqueue(j: NewJob): { id: number; duplicate: boolean }              // duplicate when the dedupe_key exists
    claimDue(now: number, owner: string, leaseMs: number, limit: number): Job[]
    extendLease(id: number, owner: string, until: number): boolean
    complete(id: number, owner: string): void
    reschedule(id: number, owner: string, runAt: number, error: string): void
    fail(id: number, owner: string, error: string): void                // sets failed_at; never claimed again
  }
  modelCalls: { insert(row: ModelCallRow): void }
}

export interface ReadTx {
  crews: { get(id: string): CrewRow | null }
  bots: { get(id: string): BotRow | null; list(): BotRow[] }
  tasks: { get(id: string): TaskRow | null; byIdempotencyKey(key: string): TaskRow | null; list(q: { before?: string; limit: number }): TaskRow[] }
  runs: { get(id: string): RunRow | null; forTask(taskId: string): RunRow[] }
  events: { after(seq: number, limit: number): EventRow[]; forTask(taskId: string): EventRow[]; lastSeq(): number }
  artifacts: { get(id: string): ArtifactRow | null; forTask(taskId: string): ArtifactRow[] }
  jobs: { nextDueAt(): number | null; list(): Job[] }
  modelCalls: { forRun(runId: string): ModelCallRow[] }
}

export interface ArtifactFiles {
  // Writes to a temporary file, fsyncs, renames to its hash path. Returns the hash and size.
  // Writing the same bytes twice keeps one file.
  put(bytes: Uint8Array): { sha256: string; size: number; storageRef: string }
  get(storageRef: string): Uint8Array
}
```

Tables of migration 0001 (columns in `snake_case`; JSON columns are TEXT holding JSON; times are milliseconds since the epoch):

| Table | Columns |
| --- | --- |
| `crews` | `id` PK, `name`, `owner`, `concurrency_cap`, `status`, `created_at` |
| `bots` | `id` PK, `crew_id`, `role`, `name`, `mission`, `backend`, `model`, `permission_profile` JSON, `volume_ref`, `status`, `created_by`, `created_at`, `updated_at` |
| `tasks` | `id` PK, `crew_id`, `root_id`, `parent_id`, `origin_kind`, `origin_ref`, `assignee_bot_id`, `title`, `intent`, `spec`, `inputs` JSON, `done_when` JSON, `authority` JSON, `depends_on` JSON, `idempotency_key` UNIQUE, `state`, `waiting_on`, `outcome`, `result` JSON, `trace_id`, `created_at`, `updated_at` |
| `runs` | `id` PK, `crew_id`, `task_id`, `attempt`, `incarnation`, `backend`, `session_ref` JSON, `sandbox_ref`, `workspace_ref`, `state`, `last_heartbeat_at`, `usage` JSON, `error_class`, `created_at`, `ended_at`; UNIQUE(`task_id`, `attempt`) |
| `events` | `seq` INTEGER PRIMARY KEY AUTOINCREMENT, `crew_id`, `task_id`, `run_id`, `type`, `actor` JSON, `payload` JSON, `trace_id`, `idempotency_key` UNIQUE, `at` |
| `artifacts` | `id` PK, `crew_id`, `task_id`, `run_id`, `name`, `media_type`, `size`, `sha256`, `storage_ref`, `trust`, `created_at`; UNIQUE(`task_id`, `name`) |
| `jobs` | `id` INTEGER PK, `crew_id`, `kind`, `payload` JSON, `run_at`, `attempts`, `max_attempts`, `lease_owner`, `lease_until`, `last_error`, `failed_at`, `dedupe_key` UNIQUE, `created_at` |
| `model_calls` | `id` PK, `crew_id`, `run_id`, `started_at`, `ended_at`, `capability`, `provider`, `model`, `status`, `input_tokens`, `output_tokens`, `cache_read_tokens`, `cache_write_tokens`, `cost_usd`, `cache_hit`, `offered_tools` JSON |
| `schema_migrations` | `version`, `applied_at` |

Use the exact columns the contracts imply; where a contract field and this table differ, the contract wins.
One database file per Crew means `seq` is already a per-Crew sequence.
The database is opened with the settings `docs/trials/durability.md` chose (at least `journal_mode=WAL`, `foreign_keys=ON` and a `busy_timeout`).

## Steps

1. Write `openCrewStore` with the driver P0-02 chose, the pragmas, and a migration runner that applies numbered migrations once, in order, inside a transaction.
2. Write migration 0001 and the typed table access.
   Rows are plain objects; JSON columns are parsed on read and serialized on write.
3. Write `jobs.claimDue` as one statement that takes the lease only on unleased or expired-lease jobs whose `run_at` has passed and whose `failed_at` is null.
4. Write the commit signal: `transact` collects what changed, and calls the listeners after a successful commit.
5. Write the artifact files.
6. Write the tests below.

## Acceptance

Vitest tests in `packages/storage/src/`, all passing:

1. `open.test.ts`: a new home creates the directory and the database, migrations run once, and opening again changes nothing.
2. `transact.test.ts`: a throwing transaction leaves no row, no event and no job, and fires no commit listener; a committed one fires one listener with the right `firstSeq`, `lastSeq` and `jobsEnqueued`.
3. `events.test.ts`: `seq` increases by one per append with no gap; a repeated `idempotency_key` returns `duplicate: true` and writes nothing; `after()` pages correctly.
4. `jobs.test.ts`: two owners claiming at once never get the same job; an expired lease can be claimed again; a lease held by another owner cannot be completed or rescheduled; a failed job is never claimed; `nextDueAt` is right.
5. `artifacts.test.ts`: the same bytes stored twice give one file and the same hash; the stored bytes read back equal; a crash between the temporary write and the rename leaves no partial file at the hash path.
6. `isolation.test.ts`: two Crews in one home have two files, and nothing written to one is readable from the other.

`npm run check` passes.

## Out of scope

- Transition rules, idempotency of commands and event semantics (P1-03).
- The job loop, retries and backoff (P1-04).
- Backup, Postgres, and any table of a later phase.

## Deliverable

One pull request titled `P1-02: Storage`.
