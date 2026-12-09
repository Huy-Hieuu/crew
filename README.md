<h1 align="center">Crew</h1>

<p align="center"><strong>Your Crew. Your AI Company.</strong></p>

<p align="center">
  State a goal.
  A Chief of Staff plans the work, builds the bots that do it, supervises them and reports back with evidence.
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-2563eb"></a>
  <a href="#status-and-roadmap"><img alt="Status: design stage" src="https://img.shields.io/badge/status-design%20stage-64748b"></a>
</p>

<p align="center">
  <img src="docs/assets/console-overview.jpg" alt="The Crew Console shows a Crew as a 3D office: the Chief of Staff, four Agent Bots, a Workflow Bot, the Crew Gateway and a paired Crew, with the goal, the task list, the approvals and the bots in panels around it" width="100%">
</p>

<p align="center"><sub>The Crew Console prototype, playing a scripted scenario on a simulated Crew.</sub></p>

Crew is an open source project that gives one person their own AI workforce.
You describe an outcome.
A Chief of Staff, an LLM manager, turns it into tasks, creates the bots the plan needs, delegates to them and reviews what comes back.
Your Crew can also hand work to another person's Crew, and accept work from it, over the open [A2A](https://github.com/a2aproject/A2A) protocol.

> **Status: design stage.**
> The [design](docs/design.md), the [plan](docs/plan.md) and the [decision records](docs/decisions/README.md) are written.
> The Console exists as a prototype on simulated data, and you can [run it today](#try-the-console) from [`apps/console`](apps/console/).
> The runtime is not built yet.
> Everything below describes the design, and the [roadmap](#status-and-roadmap) says which phase delivers each part.

## Who it is for

A person with more goals than attention can already start many AI agents.
The hard part is trusting them: that the work is planned and supervised, that it recovers after a failure, that it stays inside the permissions you gave, and that you can see all of it in one place.
Crew is for that person.
It is also for two such people who want their agents to hand work to each other in a way both sides control.

## Features

Every feature below is planned.
The last column names the phase of the [plan](docs/plan.md) that delivers it.

| Feature | What it means | Planned for |
| --- | --- | --- |
| Goal in, outcome out | You state a goal. The Chief of Staff plans the tasks, creates the bots, delegates and reports the outcome with links to the evidence. | Phase 3 |
| Two kinds of bots | An Agent Bot reasons and uses tools. A Workflow Bot runs a fixed, repeatable definition and uses a model only when a step asks for one. | Phase 3 and Phase 5 |
| Runs that survive | Tasks, sessions and events are stored, so work continues after a crash or a restart and can wait for a long time at no compute cost. | Phase 2 |
| Approvals and hard caps | Sensitive actions wait for the owner. Every tool has a permission of allow, ask or deny, and every task has a budget. | Phase 4 |
| Secrets stay outside the bots | Bots run in sandboxes and reach tools only through a gateway that holds the credentials. | Phase 4 |
| Crew to Crew | Two Crews pair once, then delegate tasks to each other over A2A 1.0, each side limited by a grant. | Phase 6 |
| Your own subscriptions | Bots run on Claude Code and the Codex CLI, signed in with the owner's plan, so the Crew needs no API key. | Phase 1 and Phase 7 |
| One Model Gateway | Every model, decision, search and embedding call goes through one gateway that picks a fast, healthy provider, holds any API keys and enforces budgets. | Phase 1 and Phase 4 |
| A small core | Six core parts; the Chief, workflows, memory, the Crew Network and the backends are packages on five extension points. | From Phase 1 |
| Latency first | Plain code starts the next step when the previous one commits, and every hop is measured. | Measured from Phase 1 |
| One Console | Goals, tasks, bots, approvals, usage and the Crew network in one interface. | A part in every phase, complete in Phase 8 |

## Architecture

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#1f2937", "primaryTextColor": "#ffffff", "primaryBorderColor": "#64748b", "lineColor": "#8b98a9", "textColor": "#ffffff", "edgeLabelBackground": "#334155", "clusterBkg": "transparent", "clusterBorder": "#8b98a9", "titleColor": "#6e7781"}, "flowchart": {"nodeSpacing": 70, "rankSpacing": 28, "wrappingWidth": 320}}}%%
flowchart TB
  owner(["Owner"])
  subgraph crew["One Crew"]
    console["Crew Console"]
    runtime["Crew Runtime<br/>tasks, events, Supervisor"]
    chief["Chief of Staff"]
    bots["Agent Bots and Workflow Bots<br/>in sandboxes"]
    crewgateway["Crew Gateway"]
    gateways["Tool Gateway and Model Gateway"]
  end
  peer(["A paired Crew"])
  tools(["Tools over MCP"])
  models(["Model vendors and search providers<br/>subscriptions and API keys"])

  owner -->|"① goal"| console
  console <-->|"② root task, ⑨ outcome"| runtime
  runtime <-->|"③ wakes, ④ plans"| chief
  runtime -->|"⑤ starts runs"| bots
  runtime <-->|"⑧ delegation"| crewgateway
  bots -->|"⑥ every call"| gateways
  gateways -.->|"⑦ approval"| console
  crewgateway <-->|"A2A"| peer
  gateways --> tools
  gateways --> models

  classDef ext fill:#475569,stroke:#8b98a9,color:#ffffff
  class owner,peer,tools,models ext
  style crew fill:none,stroke:#8b98a9,stroke-width:1px,filter:none
```

1. The owner states a goal in the Crew Console.
2. The goal becomes a root task, and one transaction appends its event.
3. The Supervisor, which is plain code, wakes the Chief of Staff with the new events.
4. The Chief creates the bots the plan needs and one task for each piece of work, with a contract and its dependencies.
5. The runtime starts a run in a sandbox for every task that is ready.
6. Every tool call and every model call leaves the sandbox through a gateway, which checks the permission and the budget.
7. A call that needs the owner's consent becomes an approval, and the task waits until the owner answers.
8. Work for another person's Crew goes through the Crew Gateway, over A2A.
9. The runtime checks each result against the task's contract, and the Chief reports the outcome to the owner.

The full diagram of the six core parts and the packages around them is in the [design](docs/design.md#4-architecture).

## How it works

### The Chief of Staff

The Chief is the owner's one point of contact.
It plans, creates and manages bots, delegates, reviews results and keeps the Crew's memory.
It never does the work itself, and it never approves anything on the owner's behalf.

The Chief runs in short turns, and an event starts each one, such as a finished task or a message from the owner.
Each turn builds its context from the database, and a turn that dies continues from its saved session.
Between turns the Supervisor watches runs, timers, budgets and retries, and it wakes the Chief only when something needs judgement.

### Agent Bots and Workflow Bots

The Chief builds two kinds of bots, each with its own identity, mission, tools, memory and permissions.

An Agent Bot is an LLM agent.
It runs on Claude Code or the Codex CLI in headless mode inside a hardened container, with the CLI's built-in tools turned off.
The only tools the model has are the ones the Tool Gateway offers it.

A Workflow Bot is a small JSON definition with five step kinds: `tool`, `agent`, `branch`, `for_each` and `wait`.
A step that needs the owner is a `tool` step on `owner.confirm`, so it waits on the same approval as any bot.
The `workflow` package runs it, and a trigger starts it: a schedule, a webhook, an internal event or a manual start.
Only an `agent` step uses a model.

Both kinds share one task record, one lifecycle and one event log, so the Console and the recovery code treat them the same way.

### Approvals, permissions and budgets

The Tool Gateway answers every tool call with allow, ask or deny.
An `ask` creates an approval and the task waits, without a running sandbox, until the owner decides.
Tool credentials live in the gateway, so a bot that reads a hostile web page has no secret to leak.
Every task has a token cap, and a task that reaches the limit of the owner's plan waits for the reset.

### Crews over A2A

<p align="center">
  <img src="docs/assets/console-delegation.jpg" alt="The Crew Gateway is open and a guest bot in the paired Crew's office works on a delegated contract review, while the task list shows the task running over A2A" width="100%">
</p>

<p align="center"><sub>A delegated task in the Console prototype: the gate is open and a guest bot in the paired Crew works on it.</sub></p>

Every owner has an independent Crew.
Two Crews pair with a one-time invite and pin each other's public key.
After that, either Chief can ask the other Crew for one of the services it offers, and a grant on each side limits what may be asked.
The receiving Crew runs the request as a normal task under a guest profile that has no access to its memory.
Memory and credentials never cross a Crew boundary.

### Latency first

A task takes the model's own time plus the time the system adds between steps.
Keeping that second part small is the runtime's first priority.

- A commit signals the next step directly.
  The job table is polled only to catch what a crash left behind.
- The Chief plans the tasks and their dependencies in one turn, and plain code starts each task when its dependencies are done.
- A message from the owner wakes the Chief at once.
- A sandbox lingers for a short time after a wait begins, so an approval that is answered quickly continues without a cold start.
- A workflow runs its steps back to back.

The design defines [six latency measures](docs/design.md#44-latency), from hand-off time to peer delay.
Their targets are fixed from the first measurements, and after that a missed target fails a test.

## Try the Console

The Console prototype runs on a simulated Crew, so it needs no server and no account.
You need Node.js 22.12 or newer.

```sh
cd apps/console
npm install
npm run dev
```

Open the address that Vite prints.
The Console starts a sample goal on its own, and any goal you type plays the same scripted plan.
The [Console README](apps/console/README.md) explains what you see and how it is built.

## Tech stack

The choices below come from the [decision records](docs/decisions/README.md).
Only the Console prototype has code so far.

| Part | Choice | State |
| --- | --- | --- |
| Language | TypeScript for the server, the Agent Runner and the Console | [Accepted](docs/decisions/0012-language.md) |
| Storage | SQLite, one database file per Crew, with plain files for large content | [Accepted](docs/decisions/0014-storage.md) |
| Durable execution | An append-only event log, explicit state machines and a small job table | [Accepted](docs/decisions/0003-durable-execution.md) |
| Agent runtime | Claude Code and the Codex CLI in headless mode, behind one backend interface | [Accepted](docs/decisions/0004-agent-runtime.md) |
| Core and extensions | Six core parts and five extension points; everything else is a package | [Proposed](docs/decisions/0015-small-core-and-extensions.md) |
| Model access | One Model Gateway: the owner's subscriptions through the vendors' CLIs, and API keys held only by the gateway for decision, search, embedding and API model calls | [Proposed](docs/decisions/0016-model-gateway.md) |
| Sandbox | A hardened Docker container per run, a volume per bot, and a separate workspace container | [Accepted](docs/decisions/0005-sandbox.md) |
| Tools | [MCP](https://github.com/modelcontextprotocol/modelcontextprotocol) servers behind the Tool Gateway | [Design](docs/design.md) |
| Crew to Crew | A2A 1.0, explicit pairing, pinned keys and short-lived signed tokens | [Accepted](docs/decisions/0008-crew-to-crew-protocol.md) |
| Memory | Rows in SQLite, shown to bots as Markdown, found by full-text search | [Accepted](docs/decisions/0007-memory.md) |
| Console | React, three.js through react-three-fiber, Zustand, Vite and Vitest | Prototype, in [`apps/console`](apps/console/) |

## Status and roadmap

The plan is ordered by dependency and carries no dates.
A phase is finished when its exit gate is met, and every acceptance criterion is an automated test.

| Phase | Goal | State |
| --- | --- | --- |
| 0. Prove the risky assumptions | Three short trials test durability, the execution backends and A2A before anything is built on them. | Next |
| 1. One task, end to end | One Agent Bot executes one task in a sandbox, watched live, and leaves a stored result. | Planned |
| 2. Runs that survive | Losing a sandbox, the server process, or both loses no work and repeats no outward action. | Planned |
| 3. The Chief plans and delegates | An owner states a goal, and the Chief creates bots and tasks, supervises them and reports the outcome. | Planned |
| 4. Safe autonomy | Bots use real outside tools without holding a secret, sensitive actions wait for the owner, and usage has a hard cap. | Planned |
| 5. Workflow Bots and triggers | The Chief can create a repeatable bot that runs without a model unless a step asks for one. | Planned |
| 6. Crew Network | Two independent Crews pair and delegate tasks to each other. | Planned |
| 7. A second execution backend | The Codex CLI joins Claude Code behind the same backend interface. | Planned |
| 8. The complete MVP | One interface shows everything, and the whole scenario runs as one proven test. | Planned |

Phases 5, 6 and 7 do not depend on each other.
Decision records 0001 to 0014 were accepted, and 0006 and 0011 are now superseded.
[0015](docs/decisions/0015-small-core-and-extensions.md) (a small core with packages) and [0016](docs/decisions/0016-model-gateway.md) (the Model Gateway) are proposed and wait for the owner's confirmation.

## Product principles

1. Owners describe outcomes, and Crew works out how to reach them.
2. Agents create agents: the Chief builds and organizes its own workforce.
3. Bots work without constant attention, within the permissions they were given.
4. Tasks survive crashes, restarts and long waits.
5. Bots collaborate within a Crew, and Crews collaborate across owners.
6. Every Crew controls its own identity, memory, tools, credentials and permissions.
7. Models, execution backends, tools and protocols sit behind small interfaces, so each can be replaced.

## Documentation

- [Design](docs/design.md): components, data model, contracts, flows, failure modes, security, observability and cost.
- [Plan](docs/plan.md): Phases 0 to 8 and what comes after the MVP, each with scope, acceptance criteria, risks and an exit gate.
- [Decision records](docs/decisions/README.md): one record per major choice, with the options that were weighed.
- [Contributing](CONTRIBUTING.md): how the plan and the decision records work.

## Prior art

Crew builds on ideas proven by [Firstmate](https://github.com/kunchenguid/firstmate), [OpenMausBot](https://github.com/milind-soni/OpenMausBot), [A2A](https://github.com/a2aproject/A2A) and [MCP](https://github.com/modelcontextprotocol/modelcontextprotocol).
The full credits are in the [design](docs/design.md#13-prior-art).

## License

[Apache-2.0](LICENSE).
