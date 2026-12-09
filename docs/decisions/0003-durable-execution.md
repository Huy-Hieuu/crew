# 0003 - Durable execution: our own event log, state machines and job table in SQLite

Status: Accepted

## Context

The runtime needs five things: a run survives process death, a task can wait for a long time at zero compute, failed steps retry with a cap, timers fire once, and every change is visible.

Crew's work is mostly waiting: for an agent that runs for hours, for an owner's approval, for another Crew.
An agent run cannot be replayed step by step, because it is an outside process with its own session.
The hard recovery question is "what did the interrupted run already do outward", and no engine answers that.

## Options

| Option | For | Against |
| --- | --- | --- |
| Our own event log, explicit state machines and a small job table in SQLite ([decision 0014](0014-storage.md)) | One source of truth: the Task and Run rows are the workflow state. A waiting task is only data, so a deploy never breaks a task that has waited for a long time. Everything can be inspected with SQL and shown in the Console. No extra service to run. A job is added in the same transaction as the event. | We write the state machines, the timers, the job mechanics and the Workflow Bot step advance ourselves. The risk is growing an accidental workflow engine. |
| The same event log and state machines in Postgres, driven by a Postgres job queue ([Graphile Worker](https://worker.graphile.org/docs) or [pg-boss](https://github.com/timgit/pg-boss), both MIT) | The job mechanics come from a proven library. Many server processes can share one database. | One more service to install and run on every machine, which [decision 0014](0014-storage.md) rules out for the first target. |
| A durable execution library on Postgres ([DBOS Transact](https://github.com/dbos-inc/dbos-docs/blob/main/docs/architecture.md), MIT) | Straight-line code for supervision loops, with saved step results. No extra server. | The engine's tables become a second record of work state next to the domain tables. Code must keep calling the same steps in the same order while runs are in flight. Recovery across several servers needs its coordination service or manual coordination. |
| A durable execution service ([Temporal](https://docs.temporal.io/workflow-execution/event), MIT) | The most proven at large scale. Signals, timers, child workflows, schedules and an interface. | One more service to run and learn from the first slice. Replay rules, in-flight versioning and history limits apply to exactly the long-waiting work Crew is made of. |
| A graph checkpointer ([LangGraph](https://docs.langchain.com/oss/python/langgraph/persistence)) | Good for the inside of one agent. | It saves state, but as far as its documentation shows nothing detects a dead process and restarts the run, and it has no timers or schedules. It is not a runtime. |

Every workflow-as-code engine has rules for code that changes while a run is in flight.
Temporal replays workflow code against its history.
[Restate](https://docs.restate.dev/services/versioning) advises against long-running handlers because old deployments must be kept around.
DBOS requires a workflow to invoke the same steps with the same inputs in the same order.

## Decision

Crew uses its own append-only event log and explicit state machines in SQLite, with a small job table in the same database file for the mechanics.

The job table holds what must happen next.
A job has a kind, a payload, a time to run at, an attempt count and a lease.
The Durable Runner claims a due job by taking the lease, runs its handler, and then removes the job or schedules a retry.
A lease that expires returns the job to the table, so a job runs at least once.

Three reasons:

1. A state machine stored as data has no problem with code that changes while a task waits.
2. Recovery of an agent run is a domain rule about outward actions, not a replay.
3. Both systems Crew learns from, working in this exact domain, ended on explicit records, events and reconciliation.

## Consequences

- One mechanism only: a transition is one transaction that appends the event, updates the row and enqueues the follow-up job.
- Every handler must be idempotent.
- A reconciler checks invariants on a timer, such as "no unfinished task without a live owner".
- A commit signals the Durable Runner directly, and the job table is polled only as a safety net, so a due job starts without delay ([design, section 4.4](../design.md#44-latency)).
- The job mechanics are Crew's own code: one table and one loop, with capped retries and a dead-letter list for jobs that keep failing.
- Phase 0 of the [plan](../plan.md) runs a fault-injection test against this design.
  If the design fails the test, the fallback is the same tables in Postgres with a Postgres job queue ([decision 0014](0014-storage.md)).
- The Durable Runner is an interface, so another engine can sit behind it later.

## Revisit when

- The Phase 0 durability trial fails for this design.
- A measured need for fan-out or throughput appears that the queue cannot meet.
  The next step is then Temporal behind the Durable Runner interface, for Workflow Bot execution only.

## Phase 0 result

Confirmed by the [durability trial](../trials/durability.md): through 200 SIGKILLs per driver, a four-hour wait and a handler change, every invariant held, and a commit wakes the job in 1.034 ms at p95.
See the [Phase 0 exit note](../trials/phase-0-exit.md).
