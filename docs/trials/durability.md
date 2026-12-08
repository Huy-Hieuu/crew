# Durability trial

Brief: [P0-02](../implementation/phase-0/02-durability-trial.md).
Measured on 2026-12-08.

## Verdict and driver

RESULT: PASS.
Choose `node:sqlite` for Phase 1.
Both drivers preserve every invariant through exactly 200 confirmed kills each and resume all 300 old timers with version 2 handlers.
All 344,000 HTTP events are acknowledged and verified in the databases, across the 20 driver, synchronous and concurrency combinations.
All eight latency cases collect 1,000 jobs each.
The trial does not require the Postgres fallback.

The drivers are in the same low-millisecond range for commit signals: `node:sqlite` p99 is 2.043 ms with FULL and 3.182 ms with NORMAL, compared with 3.835 ms and 2.265 ms for `better-sqlite3`.
Their HTTP results show no consistent advantage for `better-sqlite3`: at 500 runs, `node:sqlite` accepts 11,724.1 events/s with FULL and 15,404.1 with NORMAL, compared with 8,220.6 and 8,092.2.
At 100 runs with FULL, `better-sqlite3` is faster, while other levels favor the built-in driver.
The measurements vary by level and are not a monotonic capacity curve.
The comparable signal timings, mixed HTTP results and absence of an added native dependency favor `node:sqlite`, as the brief directs.
The native driver remains a trial dependency only.

For P0-09, retain the complete tables below rather than extrapolating one run-count ceiling.
At 10 and 50 runs, the selected driver accepts about 500 and 2,500 events/s at the offered rate.
At 100 runs with FULL it falls behind the offered 5,000 events/s, while 200 runs with NORMAL reaches 9,975.1 of the offered 10,000 events/s.
At 500 runs both settings fall behind the offered 25,000 events/s and accumulate seconds of request-to-commit latency.
The selected driver's signal p50 / p95 / p99 is 0.226 / 1.034 / 2.043 ms with FULL and 0.310 / 1.640 / 3.182 ms with NORMAL.
The corresponding poll-only p99 is 1,982.276 ms and 1,983.681 ms with a 2,000 ms poll.
These are storage and runner measurements; P0-09 sets targets after combining the other trial results, and Phase 1 measures the full runtime.

## Environment

| Item | Measured value |
| --- | --- |
| Machine | Apple M1 Pro, 8 CPUs, 16 GiB RAM, arm64 |
| OS kernel | Darwin 25.6.0 |
| Node.js | 26.14.0 |
| npm | 11.17.0 |
| Built-in driver | `node:sqlite`, shipped with Node.js 26.14.0 |
| Native driver | `better-sqlite3` 13.2.0 |
| SQLite in both drivers | 3.54.1 |
| Full run start, UTC | 2026-12-08T15:19:25.196Z |

## Method

The trial uses one SQLite file and one writer process at a time.
Both drivers use WAL and a 5,000 ms busy timeout.
The fault run uses `synchronous=FULL`; the load run measures `FULL` and `NORMAL` separately.
The temporary database files are removed when each run finishes.

Each of 300 tasks follows `queued -> running -> waiting (timer) -> running -> completed`.
A transition appends its event, updates its task row, writes its counter effect and inserts its follow-up job in one `BEGIN IMMEDIATE` transaction.
The idempotency key is the task id and step number.
The counter deliberately increments on a repeated write, so duplicate effects cannot hide behind an upsert.
Independent SQLite triggers audit every row mutation, and separate triggers reject event updates and deletes.
The final checks compare the event fold, row mutation history and effect counts.

The runner claims one due job in a transaction with a conditional lease update, executes its handler, then acknowledges it separately.
A killed worker can leave an expired lease or a committed step awaiting acknowledgement; idempotency makes either safe to retry.
Failures retry with capped backoff, moving a failed job to a trial dead-job table when its claim attempt count reaches five.
A committed due job signals a `setImmediate` runner pass.
A 2,000 ms poll and a startup scan recover work left by a dead process.

The fault script confirms exactly 200 SIGKILL exits per driver, for 400 kills total.
Its seeded pseudorandom schedule uses seed `0x51a7` and delays of 0 to 8 ms after worker readiness.
Three 1 ms synchronous windows widen the real transaction boundaries during this run only.
Every restart advances trial time by 10 seconds so abandoned leases expire without wall-clock sleeps.
After each kill, the script checks that every unfinished task still has a durable job or timer.
All tasks then enter a four-hour timer wait, the version 1 worker stops, and a version 2 worker resumes after a clock jump beyond every timer.
Version 2 adds `resumed_by: "v2"` to event payloads, and every completion must carry it.
Only `now()` reads wall-clock time; `CREW_CLOCK_OFFSET_MS` offsets that clock for leases, events and timers.
Monotonic clocks measure elapsed time without applying the trial offset.

The load client is a separate process from the sole HTTP writer.
Each simulated run offers five batches per second, ten events per batch, with a 128-byte payload per event.
Each run posts ten batches across a two-second observation window.
Arrivals are staggered across runs and scheduled at a fixed rate without waiting for previous responses.
There is no response-driven reduction in the offered rate.
Accepted throughput includes the time required to drain any backlog and never uses less than the scheduled two seconds as its denominator.
Each level uses a fresh database and checks its final committed count against the HTTP acknowledgements.
Request-to-commit latency starts before the client creates the HTTP request and ends immediately after the writer commits, using the same host's monotonic `hrtime` clock across processes.
It includes client queueing, transport and writer queueing, and excludes the response trip.

The job measure uses 1,000 separate enqueue transactions for each driver, synchronous setting and wake mode.
Arrivals target a complete 2,000 ms poll interval and yield to the event loop after every enqueue, including when behind schedule.
The startup scan finishes before sampling starts.
Each sample starts just after enqueue commit and ends at handler entry, including the lease-claim transaction.
The signal and poll measurements are separate from HTTP ingestion.
Percentiles use the nearest-rank method.

These are local process-crash and short-load measurements.
They do not simulate power loss or establish a long-term saturation ceiling.
Phase 2 repeats crash recovery on the real system, and P0-09 owns the Phase 1 latency targets.

## Commands

Use the repository's Node.js version, then run from its root:

```sh
npm ci
npm run trial -w trials/durability
npm run trial:faults -w trials/durability
npm run trial:load -w trials/durability
npm run check
npm run check:boundaries
```

`trial` runs the fault and load scripts on both drivers, so the separate commands are optional reruns.
`CREW_SQLITE_DRIVER=node:sqlite` or `CREW_SQLITE_DRIVER=better-sqlite3` selects just one driver for diagnosis.
There is no Docker or signed-in vendor dependency.

## Measured HTTP timings

All latencies are milliseconds.

| Driver | Synchronous | Runs | Accepted events/s | p50 | p95 | p99 |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| `node:sqlite` | FULL | 10 | 500.0 | 2.067 | 4.160 | 10.258 |
| `node:sqlite` | FULL | 50 | 2494.8 | 1.772 | 20.675 | 42.693 |
| `node:sqlite` | FULL | 100 | 3062.4 | 615.416 | 1213.735 | 2202.894 |
| `node:sqlite` | FULL | 200 | 8439.2 | 403.827 | 1840.017 | 2113.957 |
| `node:sqlite` | FULL | 500 | 11724.1 | 637.775 | 3937.880 | 3972.094 |
| `node:sqlite` | NORMAL | 10 | 500.0 | 0.999 | 2.930 | 22.848 |
| `node:sqlite` | NORMAL | 50 | 2500.0 | 0.939 | 2.506 | 5.610 |
| `node:sqlite` | NORMAL | 100 | 4995.6 | 0.811 | 26.760 | 98.390 |
| `node:sqlite` | NORMAL | 200 | 9975.1 | 1.657 | 267.347 | 302.933 |
| `node:sqlite` | NORMAL | 500 | 15404.1 | 646.255 | 1511.447 | 2769.393 |
| `better-sqlite3` | FULL | 10 | 500.0 | 1.595 | 3.837 | 4.942 |
| `better-sqlite3` | FULL | 50 | 2500.0 | 1.630 | 159.662 | 176.386 |
| `better-sqlite3` | FULL | 100 | 5000.0 | 2.901 | 209.021 | 302.324 |
| `better-sqlite3` | FULL | 200 | 6350.5 | 148.339 | 2114.503 | 2349.860 |
| `better-sqlite3` | FULL | 500 | 8220.6 | 1967.758 | 4119.710 | 5873.452 |
| `better-sqlite3` | NORMAL | 10 | 500.0 | 1.510 | 5.264 | 6.207 |
| `better-sqlite3` | NORMAL | 50 | 2500.0 | 1.850 | 33.718 | 68.709 |
| `better-sqlite3` | NORMAL | 100 | 4773.2 | 32.167 | 215.819 | 241.104 |
| `better-sqlite3` | NORMAL | 200 | 9987.9 | 2.516 | 27.072 | 48.599 |
| `better-sqlite3` | NORMAL | 500 | 8092.2 | 951.752 | 3794.792 | 5974.614 |

## Measured commit-to-handler timings

All latencies are milliseconds.

| Driver | Synchronous | Wake mode | Jobs | p50 | p95 | p99 |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| `node:sqlite` | FULL | commit signal | 1000 | 0.226 | 1.034 | 2.043 |
| `node:sqlite` | FULL | poll alone | 1000 | 1158.349 | 1911.404 | 1982.276 |
| `node:sqlite` | NORMAL | commit signal | 1000 | 0.310 | 1.640 | 3.182 |
| `node:sqlite` | NORMAL | poll alone | 1000 | 1099.268 | 1914.055 | 1983.681 |
| `better-sqlite3` | FULL | commit signal | 1000 | 0.253 | 1.496 | 3.835 |
| `better-sqlite3` | FULL | poll alone | 1000 | 1149.698 | 1762.957 | 1970.390 |
| `better-sqlite3` | NORMAL | commit signal | 1000 | 0.251 | 0.961 | 2.265 |
| `better-sqlite3` | NORMAL | poll alone | 1000 | 1132.350 | 1914.564 | 1984.290 |

## Full trial output

Command: `npm run trial -w trials/durability`, exit 0.

```text
> trial
> node src/trial.ts

Machine: darwin 25.6.0 arm64, Apple M1 Pro, 8 CPUs, 16 GiB RAM
Node: v26.14.0; better-sqlite3: 13.2.0
Trial started: 2026-12-08T15:19:25.196Z
SQLite (node:sqlite): 3.54.1
PASS node:sqlite 200 SIGKILLs
PASS node:sqlite unfinished ownership after every kill
PASS node:sqlite four-hour waits persisted without a worker
PASS node:sqlite completed exactly once
PASS node:sqlite contiguous unique event seq
PASS node:sqlite event fold equals task rows
PASS node:sqlite every row change has an event
PASS node:sqlite unfinished tasks have a job or timer
PASS node:sqlite one effect per step
PASS node:sqlite no dead or leftover jobs
PASS node:sqlite changed handlers resume old timers
LOAD columns: driver | synchronous | concurrent runs | accepted events/s | request-to-commit p50 / p95 / p99 ms
LOAD arrivals: 5 batches/s/run, 10 events/batch, 10 batches/run, 128-byte event payload
LOAD | node:sqlite | FULL | 10 | 500.0 | 2.067 / 4.160 / 10.258
PASS node:sqlite FULL 10 runs accepted all events
LOAD | node:sqlite | FULL | 50 | 2494.8 | 1.772 / 20.675 / 42.693
PASS node:sqlite FULL 50 runs accepted all events
LOAD | node:sqlite | FULL | 100 | 3062.4 | 615.416 / 1213.735 / 2202.894
PASS node:sqlite FULL 100 runs accepted all events
LOAD | node:sqlite | FULL | 200 | 8439.2 | 403.827 / 1840.017 / 2113.957
PASS node:sqlite FULL 200 runs accepted all events
LOAD | node:sqlite | FULL | 500 | 11724.1 | 637.775 / 3937.880 / 3972.094
PASS node:sqlite FULL 500 runs accepted all events
JOBS | node:sqlite | FULL | commit signal | 1000 | 0.226 / 1.034 / 2.043
PASS node:sqlite FULL signal 1000 jobs
JOBS | node:sqlite | FULL | poll alone | 1000 | 1158.349 / 1911.404 / 1982.276
PASS node:sqlite FULL poll 1000 jobs
LOAD | node:sqlite | NORMAL | 10 | 500.0 | 0.999 / 2.930 / 22.848
PASS node:sqlite NORMAL 10 runs accepted all events
LOAD | node:sqlite | NORMAL | 50 | 2500.0 | 0.939 / 2.506 / 5.610
PASS node:sqlite NORMAL 50 runs accepted all events
LOAD | node:sqlite | NORMAL | 100 | 4995.6 | 0.811 / 26.760 / 98.390
PASS node:sqlite NORMAL 100 runs accepted all events
LOAD | node:sqlite | NORMAL | 200 | 9975.1 | 1.657 / 267.347 / 302.933
PASS node:sqlite NORMAL 200 runs accepted all events
LOAD | node:sqlite | NORMAL | 500 | 15404.1 | 646.255 / 1511.447 / 2769.393
PASS node:sqlite NORMAL 500 runs accepted all events
JOBS | node:sqlite | NORMAL | commit signal | 1000 | 0.310 / 1.640 / 3.182
PASS node:sqlite NORMAL signal 1000 jobs
JOBS | node:sqlite | NORMAL | poll alone | 1000 | 1099.268 / 1914.055 / 1983.681
PASS node:sqlite NORMAL poll 1000 jobs
SQLite (better-sqlite3): 3.54.1
PASS better-sqlite3 200 SIGKILLs
PASS better-sqlite3 unfinished ownership after every kill
PASS better-sqlite3 four-hour waits persisted without a worker
PASS better-sqlite3 completed exactly once
PASS better-sqlite3 contiguous unique event seq
PASS better-sqlite3 event fold equals task rows
PASS better-sqlite3 every row change has an event
PASS better-sqlite3 unfinished tasks have a job or timer
PASS better-sqlite3 one effect per step
PASS better-sqlite3 no dead or leftover jobs
PASS better-sqlite3 changed handlers resume old timers
LOAD columns: driver | synchronous | concurrent runs | accepted events/s | request-to-commit p50 / p95 / p99 ms
LOAD arrivals: 5 batches/s/run, 10 events/batch, 10 batches/run, 128-byte event payload
LOAD | better-sqlite3 | FULL | 10 | 500.0 | 1.595 / 3.837 / 4.942
PASS better-sqlite3 FULL 10 runs accepted all events
LOAD | better-sqlite3 | FULL | 50 | 2500.0 | 1.630 / 159.662 / 176.386
PASS better-sqlite3 FULL 50 runs accepted all events
LOAD | better-sqlite3 | FULL | 100 | 5000.0 | 2.901 / 209.021 / 302.324
PASS better-sqlite3 FULL 100 runs accepted all events
LOAD | better-sqlite3 | FULL | 200 | 6350.5 | 148.339 / 2114.503 / 2349.860
PASS better-sqlite3 FULL 200 runs accepted all events
LOAD | better-sqlite3 | FULL | 500 | 8220.6 | 1967.758 / 4119.710 / 5873.452
PASS better-sqlite3 FULL 500 runs accepted all events
JOBS | better-sqlite3 | FULL | commit signal | 1000 | 0.253 / 1.496 / 3.835
PASS better-sqlite3 FULL signal 1000 jobs
JOBS | better-sqlite3 | FULL | poll alone | 1000 | 1149.698 / 1762.957 / 1970.390
PASS better-sqlite3 FULL poll 1000 jobs
LOAD | better-sqlite3 | NORMAL | 10 | 500.0 | 1.510 / 5.264 / 6.207
PASS better-sqlite3 NORMAL 10 runs accepted all events
LOAD | better-sqlite3 | NORMAL | 50 | 2500.0 | 1.850 / 33.718 / 68.709
PASS better-sqlite3 NORMAL 50 runs accepted all events
LOAD | better-sqlite3 | NORMAL | 100 | 4773.2 | 32.167 / 215.819 / 241.104
PASS better-sqlite3 NORMAL 100 runs accepted all events
LOAD | better-sqlite3 | NORMAL | 200 | 9987.9 | 2.516 / 27.072 / 48.599
PASS better-sqlite3 NORMAL 200 runs accepted all events
LOAD | better-sqlite3 | NORMAL | 500 | 8092.2 | 951.752 / 3794.792 / 5974.614
PASS better-sqlite3 NORMAL 500 runs accepted all events
JOBS | better-sqlite3 | NORMAL | commit signal | 1000 | 0.251 / 0.961 / 2.265
PASS better-sqlite3 NORMAL signal 1000 jobs
JOBS | better-sqlite3 | NORMAL | poll alone | 1000 | 1132.350 / 1914.564 / 1984.290
PASS better-sqlite3 NORMAL poll 1000 jobs
RESULT: PASS
```

## Broken write-path proof

For this proof, a temporary copy of `machine.ts` captures the event insert and appends it in a second transaction after the row, effect and follow-up job commit.
The final handler of a single task is killed with SIGKILL between those transactions.
The same invariant checker then observes a completed row with its completion event missing.
Both drivers fail the completion, event-fold and independent row-change checks, while the effect and ownership checks continue to pass.
The proof exits 1 as expected.
The atomic source is restored, and the full passing run above uses it.

```text
Broken node:sqlite: child exit signal SIGKILL after row commit, before event commit
FAIL node:sqlite completed exactly once: terminal count differs
PASS node:sqlite contiguous unique event seq
FAIL node:sqlite event fold equals task rows: invalid event fold or row mismatch
FAIL node:sqlite every row change has an event: independent row mutation audit differs from events
PASS node:sqlite unfinished tasks have a job or timer
PASS node:sqlite one effect per step
PASS node:sqlite no dead or leftover jobs
Broken better-sqlite3: child exit signal SIGKILL after row commit, before event commit
FAIL better-sqlite3 completed exactly once: terminal count differs
PASS better-sqlite3 contiguous unique event seq
FAIL better-sqlite3 event fold equals task rows: invalid event fold or row mismatch
FAIL better-sqlite3 every row change has an event: independent row mutation audit differs from events
PASS better-sqlite3 unfinished tasks have a job or timer
PASS better-sqlite3 one effect per step
PASS better-sqlite3 no dead or leftover jobs
RESULT: FAIL
```
