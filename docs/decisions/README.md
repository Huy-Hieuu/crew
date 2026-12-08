# Decision records

Each file here records one major choice: the context, the options, the decision, its consequences and when to revisit it.
The [design](../design.md) says what Crew is; these records say why.
How records are added and changed is in [CONTRIBUTING.md](../../CONTRIBUTING.md).

| No. | Decision | Status |
| --- | --- | --- |
| [0001](0001-starting-point.md) | Starting point: a new codebase that ports proven pieces from OpenMausBot | Accepted |
| [0002](0002-hosting-shape.md) | Hosting shape: one Crew server, self-hosted single owner first | Proposed - default, awaiting owner confirmation |
| [0003](0003-durable-execution.md) | Durable execution: our own event log, state machines and job table in SQLite | Accepted |
| [0004](0004-agent-runtime.md) | Agent runtime: the vendors' own CLIs in headless mode | Accepted |
| [0005](0005-sandbox.md) | Sandbox: a hardened Docker container per run | Accepted |
| [0006](0006-workflow-representation.md) | Workflow representation: a small declarative definition | Accepted |
| [0007](0007-memory.md) | Memory: rows in SQLite with full-text search | Accepted |
| [0008](0008-crew-to-crew-protocol.md) | Crew-to-Crew protocol: A2A 1.0 | Accepted |
| [0009](0009-identity-and-trust.md) | Identity and trust between Crews: explicit pairing | Accepted |
| [0010](0010-chief-execution-model.md) | How the Chief runs: event-driven turns | Accepted |
| [0011](0011-model-payment.md) | Model payment: the owner's subscriptions, through the vendors' own CLIs | Accepted |
| [0012](0012-language.md) | Language: TypeScript | Proposed - default, awaiting owner confirmation |
| [0013](0013-first-goal-domain.md) | First goal domain: research that ends in a document | Proposed - default, awaiting owner confirmation |
| [0014](0014-storage.md) | Storage: SQLite and plain files | Accepted |

A proposed record is the working default.
The design and the plan are written against it, and Phase 0 of the [plan](../plan.md) does not close until the project owner has confirmed or replaced it.
