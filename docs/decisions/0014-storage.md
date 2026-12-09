# 0014 - Storage: SQLite and plain files

Status: Accepted

## Context

Every component keeps its records in one system of record ([design, section 4](../design.md#4-architecture)).
The project owner wants Crew to run smoothly on a local machine.
The owner also wants the system as simple and light as it can be, because a light system is easier to run in many environments and easier to scale later.
The first target is a self-hosted Crew for one owner ([decision 0002](0002-hosting-shape.md)).

The design asks three things of storage:

1. One transaction that appends an Event, updates a row and adds a follow-up job.
2. Full-text search for memory.
3. Isolation between Crews.

## Options

| Option | For | Against |
| --- | --- | --- |
| SQLite, one database file per Crew, with plain files for large content | No database service to install or operate: the database is a file inside the server process. A Crew is one directory, so backup, move and delete are file operations. One Crew cannot read another Crew's rows, because they are in another file. Readers do not block the writer in [write-ahead log mode](https://www.sqlite.org/wal.html), and [full-text search](https://www.sqlite.org/fts5.html) is built in. | Only one writer at a time per file ([appropriate uses for SQLite](https://www.sqlite.org/whentouse.html)), so one server process owns a Crew. Crew must build the job mechanics that a Postgres queue library would give. The file must be on a local disk ([SQLite over a network](https://www.sqlite.org/useovernet.html)). |
| Postgres with a Postgres job queue ([Graphile Worker](https://worker.graphile.org/docs) or [pg-boss](https://github.com/timgit/pg-boss)) | Many writers and many server processes on one database. Proven job queue libraries. Row-level security. | One more service to install, run, upgrade and back up, also on a laptop. Heavier than a single owner needs. |
| Plain files only | The lightest option, and readable with any tool. | No transaction across several records, no index and no query. Crew has many bots that write at once and a Console that queries, so it would have to rebuild what a database gives. |

## Decision

Crew stores its records in SQLite and its large content in plain files.
The project owner made this choice.

- Each Crew has one data directory: one SQLite database file and the Crew's files.
- Records that change and are queried are rows: every entity in the [data model](../design.md#5-data-model), and the job table.
- Large or opaque content is a plain file in the Crew's directory, and a row points to it by path and content hash.
  Artifacts are stored this way.
- One server process owns a Crew's database file, and every write goes through that process.
- The database runs in write-ahead log mode, so the Console and the Chief can read while a write is in progress.
- All access goes through one storage interface, so another engine can sit behind it later.

## Consequences

- A local run needs no database service: the server starts and creates the file.
  Docker is still needed for the sandboxes ([decision 0005](0005-sandbox.md)).
- Isolation between Crews is physical: one file per Crew, instead of a rule inside a shared database.
  Rows still carry the Crew id, so data can be exported, merged or moved to another engine.
- Crew owns the job mechanics: claim, lease, retry, delay and schedule, in one job table in the same file ([decision 0003](0003-durable-execution.md)).
- A component that writes runs inside the server process that owns the file, or calls that process.
  It never opens the file itself.
- The data directory must be on a local disk, not on a network file system.
- A backup is a consistent copy of the database file ([SQLite backup](https://www.sqlite.org/backup.html)) plus the Crew's files and the bot volumes.
- Scale comes from more servers, not from a bigger database.
  A Crew moves to another server by moving its directory, and Crews on different servers already talk through the Crew Gateway.
- One Crew's writes cannot be spread over several server processes.
- Phase 0 of the [plan](../plan.md) runs the fault script and a write-load measure against this choice.

## Revisit when

- The Phase 0 durability trial fails on SQLite.
- One Crew's measured write load is more than one writer can serve.
- One Crew must be served by several server processes at once, for availability or for load.

The next step in each case is Postgres with a Postgres job queue behind the same storage interface, and the project owner decides it.

## Phase 0 result

Confirmed by the [durability trial](../trials/durability.md): SQLite kept every invariant, and the driver is `node:sqlite`.
See the [Phase 0 exit note](../trials/phase-0-exit.md).
