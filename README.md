# Crew

**Your Crew. Your AI Company.**

Crew gives you your own AI workforce.
You describe a goal.
A Chief of Staff plans the work, builds the bots it needs, delegates to them, supervises them and reports the outcome with evidence.
Your Crew can also delegate work to other people's Crews, and accept work from them, over the open A2A protocol.

> **Status: design stage.**
> There is no product code in this repository yet.
> The design, the plan and the decision records are written, and Phase 0 of the plan is next.

## What Crew is

Crew is goal-first, not workflow-first.
You state an outcome, and Crew works out how to reach it.

It has four parts:

- **Chief of Staff.**
  The one point of contact for the owner.
  It turns a goal into tasks, creates and manages bots, delegates, reviews results and keeps the Crew's memory.
  It never does the work itself and never approves anything on the owner's behalf.
- **Bot Factory.**
  The Chief creates two kinds of bots.
  An **Agent Bot** is an LLM-driven agent that reasons, uses tools and makes decisions.
  A **Workflow Bot** is a structured, repeatable workflow with triggers and conditions that runs without a model unless a step asks for one.
  Every bot has its own identity, mission, tools, memory and permissions.
- **Crew Runtime.**
  Durable, event-driven execution.
  Tasks, sessions and state are stored, so work survives crashes and restarts and can wait for a long time at no compute cost.
  Hand-offs between tasks, bots and Crews are started by plain code the moment the previous step commits, so the system adds as little delay as it can.
  Bots run on Claude Code and the Codex CLI inside sandboxes, signed in with the owner's own subscriptions, so no API key is needed.
  Sensitive actions wait for the owner's approval, and usage has hard caps.
- **Crew Network.**
  Every owner has an independent Crew.
  Two Crews pair explicitly, and then delegate tasks to each other over [A2A](https://github.com/a2aproject/A2A), with a grant on each side that limits what the other may ask for.
  Memory and credentials never cross a Crew boundary.

## Who it is for

A person with more goals than attention can already start many AI agents.
What they cannot do is trust that the work is planned, supervised, recovered after a failure, kept inside the permissions they gave, and visible in one place.
Crew is for that person, and for two such people who want their agents to hand work to each other in a way both sides control.

## Architecture

```mermaid
flowchart TB
  owner(["Owner"])
  peer(["Another owner's Crew"])
  subgraph crew["One Crew"]
    console["Crew Console<br/>goals, approvals, tasks, cost"]
    chief["Chief of Staff<br/>plans, creates bots, delegates"]
    runtime["Crew Runtime<br/>tasks, events, supervision, recovery"]
    subgraph sandboxes["Sandboxes"]
      agentbots["Agent Bots"]
      workflowbots["Workflow Bots"]
    end
    gateways["Tool Gateway and LLM Gateway<br/>permissions, approvals, credentials, budgets"]
    crewgateway["Crew Gateway<br/>pairing and peer grants"]
  end
  tools(["Tools over MCP"])
  models(["Model providers"])

  owner --> console --> chief
  chief --> runtime
  runtime --> agentbots
  runtime --> workflowbots
  agentbots --> gateways
  workflowbots --> gateways
  gateways --> tools
  gateways --> models
  runtime <--> crewgateway
  crewgateway <-->|"A2A"| peer
```

The full component diagram is in the [design](docs/design.md#4-architecture).

## The design on one page

Crew is a task system with an LLM manager on top.
Every piece of work is a Task with an explicit contract.
Every change is one database transaction that appends an Event and updates the Task.
Plain code (the Supervisor) watches runs, timers, budgets and retries, and wakes the Chief of Staff only when a judgement is needed.
The Chief plans, creates bots and delegates, but never does the work and never approves anything on the owner's behalf.
Bots run in sandboxes and reach tools and models only through two gateways, which enforce permissions, approvals and budgets and keep tool secrets away from the bots.
Models are used through the owner's own subscriptions: Crew runs Claude Code and the Codex CLI, signed in by the owner, and needs no API key.
Crews talk to each other through one door only, the Crew Gateway, using the A2A protocol.

| Major choice | Decision | Later, if needed |
| --- | --- | --- |
| Starting point | A new, small codebase that ports proven pieces from OpenMausBot (Apache-2.0) and copies patterns from Firstmate | Reconsider if ported code grows into most of the codebase |
| Hosting shape | One Crew server that hosts one or many Crews, self-hosted for a single owner first | A dedicated stack per Crew for customers who require it |
| Durable execution | Our own append-only event log, explicit state machines and a small job table in SQLite | Temporal for Workflow Bot execution, behind the same runner interface |
| Storage | SQLite, one database file per Crew, with plain files for large content, so a local run needs no database service | Postgres behind the same storage interface |
| Agent runtime | The vendors' own agent CLIs in headless mode (Claude Code, Codex CLI), with their built-in tools off, behind one small backend interface | More backends through the same interface |
| Model payment | The owner's own subscriptions, through the vendors' own CLIs, with API keys only for small decision models | API keys held by the LLM Gateway, for a hosted service |
| Sandbox | Hardened Docker container per run with a persistent volume per bot, and a separate workspace container for a bot's shell and files | gVisor runtime on the same containers, then microVMs for hosted multi-tenant use |
| Workflow Bots | A small declarative JSON definition with six step kinds, validated by a schema and run by our interpreter | Code steps, a visual editor, the CNCF Serverless Workflow format |
| Memory | Rows in SQLite, shown to bots as markdown, found by full-text search | Vector search in the same database file |
| Crew-to-Crew protocol | A2A 1.0, one public agent per Crew (the Chief's public face), polling for results | Streaming, push notifications, public discovery |
| Identity and trust | Explicit pairing with a one-time invite, pinned public keys, short-lived signed tokens, per-peer grants | Signed Agent Cards and a registry for an open network, then reputation and payments |

Four properties the design defends hardest:

1. One record, one lifecycle and one wake path for all work, whether it comes from the owner, the Chief, a bot, a trigger or another Crew.
2. Plain code owns the mechanics and the LLM owns the judgement.
   Nothing that must happen depends on a model remembering to do it.
3. Authority is explicit and enforced at two choke points (the Tool Gateway and the sandbox boundary), not by asking the model to behave.
4. Work moves fast.
   Plain code starts the next step the moment the previous one commits, with no model call, no poll and no cold start in between where one can be avoided.

## Product principles

1. **Goal-first, not workflow-first.**
   Owners describe outcomes, and Crew works out how to reach them.
2. **Agents create agents.**
   The Chief builds and organizes its own workforce.
3. **Autonomous by default.**
   Bots work without constant attention, within explicitly granted permissions.
4. **Durable execution.**
   Tasks survive crashes, restarts and long waits.
5. **Collaborative by design.**
   Bots collaborate within a Crew, and Crews collaborate across owners.
6. **Secure ownership.**
   Every Crew controls its own identity, memory, tools, credentials and permissions.
7. **Extensible architecture.**
   Several models, execution backends, tools and protocols are supported behind small interfaces.

## Project status

Crew is at the design stage.
Phase 0 of the plan is next: three short trials that test the riskiest assumptions of the design (durability, execution backends, the A2A protocol) before anything is built on them.

The MVP is the smallest system that shows the whole vision: an owner creates a Crew, states a goal, the Chief creates bots that do the work under supervision, tasks recover from failures, two independent Crews delegate to each other, and one interface shows all of it.

Three decisions are still proposed defaults that the project owner has to confirm: the hosting shape, the language and the first goal domain.

## Documents

- [Design](docs/design.md): components, data model, contracts, flows, failure modes, security, observability and cost.
- [Plan](docs/plan.md): Phases 0 to 8 and beyond the MVP, each with scope, acceptance criteria, risks and an exit gate.
- [Decision records](docs/decisions/README.md): one record per major choice, with the options that were weighed.
- [Contributing](CONTRIBUTING.md): how the plan and the decision records work.

## Prior art

Crew builds on ideas proven by [Firstmate](https://github.com/kunchenguid/firstmate), [OpenMausBot](https://github.com/milind-soni/OpenMausBot), [A2A](https://github.com/a2aproject/A2A) and [MCP](https://github.com/modelcontextprotocol/modelcontextprotocol).
The full credits are in the [design](docs/design.md#13-prior-art).

## License

[Apache-2.0](LICENSE).
