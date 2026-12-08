# 0010 - How the Chief runs: event-driven turns

Status: Accepted

## Context

The Chief of Staff is the part of a Crew with the most authority: it plans, creates bots and delegates.
It must survive restarts without losing track of work, cost nothing while nothing needs a judgement, and be hard to steer with content the owner did not write.

## Options

| Option | For | Against |
| --- | --- | --- |
| Event-driven turns: each wake rebuilds the Chief's context from the database, handles a batch of events and ends | A restart loses nothing. Idle time costs no tokens. Context stays small. | The Chief has no free-flowing memory of earlier turns, so what matters must be written down. |
| One endless conversation that is compacted when it grows | The model "remembers" naturally. | Truth lives in a conversation that can be lost or compacted away. Such a session needs guards to keep it alive and attentive. |
| No agent: a fixed planning pipeline | Predictable. | It is workflow-first, which is the opposite of the first product principle. |

## Decision

The Chief runs in event-driven turns.
The Supervisor wakes it only when a judgement is needed, never on progress.
Each turn rebuilds its context from the database: the role contract, the Crew profile, a snapshot of open tasks, bots and approvals, and the new events.
The Chief's only tools are control-plane tools.
It has no shell, no files, no web access and no `approve` tool.

## Consequences

- The Chief inbox has a cursor that moves only when a turn ends, so a turn that dies is continued from its saved session ([design, section 6.6](../design.md#66-the-chief-inbox-and-wake-protocol)).
- Anything the Chief must remember between turns is written to the database or to Crew memory.
- The Chief can set a follow-up timer for itself, so it never stays awake to wait.
- The part of the system with the most authority reads the least untrusted content.
- Several events that arrive together are handled in one turn, which keeps the number of turns per goal low.
  A message from the owner is never held back for a batch.
- The Chief plans tasks with their dependencies in one turn, so plain code can start each task when it is ready, without another Chief turn.
- Plan quality depends on the state snapshot being complete, so the snapshot is tested with a scripted set of goals.

## Revisit when

- The scripted goals in Phase 3 of the [plan](../plan.md) show that the Chief loses needed context between turns, and that writing it down does not fix it.
