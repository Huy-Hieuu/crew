# Crew design

This document describes how Crew is designed: a small core, the packages that plug into it, the data model, the contracts between parts, the main flows, and how the system fails, recovers and stays safe.
The order of work is in the [plan](plan.md).
The reasons behind each major choice are in the [decision records](decisions/README.md).

Nothing in this design has been executed yet, beyond the Phase 0 trials of the plan.
The design was simplified after a study of the Pi coding agent ([decision 0015](decisions/0015-small-core-and-extensions.md)), and the LLM Gateway was replaced by the Model Gateway ([decision 0016](decisions/0016-model-gateway.md)).

## Contents

1. [The design on one page](#1-the-design-on-one-page)
2. [Problem, goals and non-goals](#2-problem-goals-and-non-goals)
3. [Major choices](#3-major-choices)
4. [Architecture](#4-architecture)
5. [Data model](#5-data-model)
6. [Key contracts](#6-key-contracts)
7. [Main flows](#7-main-flows)
8. [Failure modes and recovery](#8-failure-modes-and-recovery)
9. [Security and permissions](#9-security-and-permissions)
10. [Observability](#10-observability)
11. [Cost](#11-cost)
12. [Open technical questions](#12-open-technical-questions)
13. [Prior art](#13-prior-art)

## 1. The design on one page

Crew is a task system with an LLM manager on top, built as a small core with everything else in packages.
Every piece of work is a Task with an explicit contract.
Every change is one database transaction that appends an Event and updates the Task.
Plain code (the Supervisor) watches runs, timers, budgets and retries, and wakes the Chief of Staff only when a judgement is needed.
The Chief plans, creates bots and delegates, but never does the work and never approves anything on the owner's behalf.
Bots run in sandboxes and reach tools and models only through two gateways.
The Tool Gateway enforces permissions and approvals and keeps tool secrets away from the bots.
The Model Gateway carries every model-like call (chat models, decision models, web search, embeddings), routes it to a provider, holds the owner's API keys and enforces budgets.
Bots run on the owner's own subscriptions through Claude Code and the Codex CLI, so a Crew needs no API key.
Crews talk to each other through one door only, the Crew Gateway, using the A2A protocol.
The core has six parts; the Chief, workflows, memory, the Crew Gateway, backends and model providers are packages on five extension points.

| Major choice | Decision | Later, if needed | Record |
| --- | --- | --- | --- |
| Starting point | A new, small codebase that ports proven pieces from OpenMausBot (Apache-2.0) and copies patterns from Firstmate | Reconsider if ported code grows into most of the codebase | [0001](decisions/0001-starting-point.md) |
| Hosting shape | One Crew server that hosts one or many Crews, with the same build for self-hosted and hosted use, and a self-hosted single owner as the first target | A dedicated stack per Crew for customers who require it | [0002](decisions/0002-hosting-shape.md) |
| Durable execution | Our own append-only event log, explicit state machines and a small job table in SQLite | Temporal for Workflow Bot execution, behind the same runner interface | [0003](decisions/0003-durable-execution.md) |
| Agent runtime | The vendors' own agent CLIs in headless mode (Claude Code, Codex CLI), with their built-in tools off, behind one small backend interface | More backends through the same interface | [0004](decisions/0004-agent-runtime.md) |
| Sandbox | Hardened Docker container per run with a persistent volume per bot, and a separate workspace container for a bot's shell and files | gVisor runtime on the same containers, then microVMs for hosted multi-tenant use | [0005](decisions/0005-sandbox.md) |
| Memory | Rows in SQLite, shown to bots as markdown, found by full-text search | Vector search in the same database file | [0007](decisions/0007-memory.md) |
| Crew-to-Crew protocol | A2A 1.0, one public agent per Crew (the Chief's public face), polling for results | Streaming, push notifications, public discovery | [0008](decisions/0008-crew-to-crew-protocol.md) |
| Identity and trust | Explicit pairing with a one-time invite, pinned public keys, short-lived signed tokens, per-peer grants | Signed Agent Cards and a registry for an open network, then reputation and payments | [0009](decisions/0009-identity-and-trust.md) |
| How the Chief runs | Event-driven turns that rebuild context from the database | - | [0010](decisions/0010-chief-execution-model.md) |
| Language | TypeScript for the whole system | - | [0012](decisions/0012-language.md) |
| First goal domain | Research and analysis that ends in a document | Software work on a repository | [0013](decisions/0013-first-goal-domain.md) |
| Storage | SQLite, one database file per Crew, with plain files for large content | Postgres with a Postgres job queue, behind the same storage interface | [0014](decisions/0014-storage.md) |
| Core and extensions | Six core parts and five extension points; the Chief, workflows (five step kinds), memory, the Crew Gateway, backends and providers are packages | Remove an extension point that stays unused | [0015](decisions/0015-small-core-and-extensions.md) |
| Model access | One Model Gateway: a pass-through lane for the vendors' CLIs on the owner's subscriptions, and a routed lane for chat, decision, search and embedding calls with the owner's API keys | Bifrost behind the same request API if the overhead targets are missed | [0016](decisions/0016-model-gateway.md) |

The five properties this design defends hardest:

1. One record, one lifecycle and one wake path for all work, whether it comes from the owner, the Chief, a bot, a trigger or another Crew.
2. Plain code owns the mechanics and the LLM owns the judgement.
   Nothing that must happen depends on a model remembering to do it.
3. Authority is explicit and enforced at three choke points (the Tool Gateway, the Model Gateway and the sandbox boundary), not by asking the model to behave.
4. Work moves fast.
   Plain code starts the next step the moment the previous one commits, with no model call, no poll and no cold start in between where one can be avoided.
5. The core stays small.
   A feature is a package on an extension point, and a new core part needs a decision record.

## 2. Problem, goals and non-goals

### 2.1 Problem

A person with more goals than attention can already start many AI agents.
What they cannot do is trust that the work is planned, supervised, recovered after a failure, kept inside the permissions they gave, and visible in one place.
Today they either watch sessions by hand, or build fixed workflows that cannot plan.
And one person's agents cannot hand work to another person's agents in a way that both sides can control.

### 2.2 Goals

1. An owner creates a Crew and gets a Chief of Staff.
2. The owner states a goal in plain language and gets an outcome with evidence.
3. The Chief creates Agent Bots and Workflow Bots, and gives each a mission, tools, memory and permissions.
4. Bots run and collaborate under supervision, without the owner watching.
5. A task survives the loss of any process, sandbox or server, and no outward action is done twice.
6. Two independent Crews pair, and delegate tasks to each other with clear limits on what each side may do.
7. The owner sees every task, bot, run state, approval, cost and result in one interface.
8. Sensitive actions wait for the owner, and usage has hard caps.
9. The same build runs for one self-hosted owner and for a service that hosts many Crews.
10. Work moves between the owner, the Chief, bots and Crews without avoidable delay.

Goals 1 to 7 are the seven points of the MVP, as listed in the [plan](plan.md#the-mvp).
Goals 8 and 9 come from the product principles: autonomy only within explicitly granted permissions, and secure ownership.
Goal 10 is the project owner's first priority for the runtime (section 4.4).

### 2.3 Non-goals for the MVP

- A visual workflow builder.
  The Chief writes workflow definitions and the Console shows them read-only.
- A marketplace, reputation or paid delegation.
- An open public network with discovery.
  The MVP uses explicit pairing between two owners.
- Several humans with roles inside one Crew.
- Bots that create bots.
  Only the Chief creates bots.
- Driving interactive terminal agents.
  This is excluded for good, not only for the MVP.
- Automatic self-improvement of prompts or bots.
  The MVP only records learnings in memory.
- Mobile apps, voice, and chat-app notifications.
- High availability across regions.

## 3. Major choices

Each choice below states what was chosen and the parts of it that the rest of this document relies on.
The alternatives, the trade-offs and the conditions for revisiting each choice are in its decision record.

### 3.1 Starting point

Crew is a new codebase in this repository.
It ports proven pieces from OpenMausBot under Apache-2.0 with attribution, starting with the Claude and Codex drivers and the credential broker idea.
It copies patterns, not code, from Firstmate.
See [0001](decisions/0001-starting-point.md).

### 3.2 Hosting shape

One Crew server hosts one or many Crews.
A Crew is a tenant, isolated by its own data directory and by a sandbox per bot.
The system scales by adding sandbox hosts, then by adding servers and moving Crews between them.
Crews always talk to each other through the Crew Gateway, even when they live on the same server.
The first target is a self-hosted Crew for one owner, and the MVP proves independence by running two Crews as two separate deployments.
See [0002](decisions/0002-hosting-shape.md).

### 3.3 Durable execution

The runtime needs five things: a run survives process death, a task can wait for a long time at zero compute, failed steps retry with a cap, timers fire once, and every change is visible.

Crew gets them from its own event log and explicit state machines in SQLite, with a small job table in the same database file for the mechanics.
The job table holds what must happen next, and the Durable Runner claims a due job with a lease, so a job runs at least once.
A commit signals the runner directly, so a job that is due now starts without waiting for a poll (section 4.4).
The Task and Run rows are the workflow state, so there is one source of truth.
A waiting task is only data, so a deploy never breaks a task that has waited for a long time.

The risk of this choice is growing an accidental workflow engine.
It is contained in four ways:

- One mechanism only: a transition is one transaction that appends the event, updates the row and enqueues the follow-up job.
- Every handler is idempotent.
- A reconciler checks invariants on a timer, such as "no unfinished task without a live owner".
- Phase 0 of the plan runs a fault-injection test against this design, so the choice is confirmed by a test and not by argument.

See [0003](decisions/0003-durable-execution.md).

### 3.4 Agent runtime

Bots run on the vendors' own agent CLIs in headless mode, which emit structured events: Claude Code and the Codex CLI.
They sit behind one small Execution Backend interface with seven methods and one normalized event stream (section 6.3).
A backend that cannot emit structured events is not supported.
A backend runs with its built-in tools switched off, so its only tools are the ones the Tool Gateway offers to that run.
The Chief runs on the same backends as the bots, and its only tools are the control-plane tools.
Each backend is a runtime package on the `runtimes` extension point (section 4.5).
See [0004](decisions/0004-agent-runtime.md).

### 3.5 Sandbox

Every run executes in a sandbox started through a Sandbox Provider interface, with a hardened Docker provider first.
The container drops all capabilities, runs as a non-root user, has no network except to the two gateways, and mounts only the bot's own session files and the vendor's login directory.
The sandbox holds the Agent Runner and the backend's CLI, and no code or file read chosen by the model happens in it.
A bot that needs a shell and files gets a workspace: a second hardened container with the bot's workspace files, no login and no network, reached only through workspace tools at the Tool Gateway.
Each bot has its own volume, which holds its session files and its workspace files between runs.
See [0005](decisions/0005-sandbox.md).

### 3.6 Workflow representation

A Workflow Bot is a declarative definition with five step kinds: `tool`, `agent`, `branch`, `for_each` and `wait`.
A step that needs the owner is a `tool` step on the `owner.confirm` tool, whose grant is always `ask`, so workflows and bots share one approval gate.
Integrations come from MCP: any tool behind the Tool Gateway is a workflow step, so Crew does not rebuild a library of integration nodes.
Conditions use a small safe expression language and never arbitrary code.
The design relies on schema validation and a repair loop, not on the model writing a valid definition the first time.
The interpreter is a runtime package, so a Workflow Bot run is a normal run of the Runtime and there is no second engine.
See [0015](decisions/0015-small-core-and-extensions.md), which replaces [0006](decisions/0006-workflow-representation.md).

### 3.7 Memory

Memory entries are rows in SQLite, shown to bots as markdown and found by its built-in full-text search.
Memory is a tool pack, not a core service: bots read and write it through `search_memory` and `write_memory` behind the Tool Gateway.
Four rules matter more than the storage:

1. Only a small, fixed part is always loaded: the owner's profile and the bot's own notes.
   Everything else is found on demand.
2. A bot writes only its own memory.
   Crew-wide memory is written by the Chief or the owner, so one compromised bot cannot poison what every bot reads.
3. Memory never crosses a Crew boundary.
   A task from another Crew gets what is in its brief and nothing else.
4. Memory holds only what cannot be looked up again.
   What already lives in a task, an artifact or an outside system is kept as a pointer to it.

See [0007](decisions/0007-memory.md).

### 3.8 Crew-to-Crew protocol

A2A 1.0 is the only protocol between Crews, and it is kept inside the Crew Gateway.
The Crew Gateway is a package: a front end that serves A2A calls over the Crew API, the `delegate_to_peer` tool behind the Tool Gateway, and a hook that polls peers for results.
A Crew publishes exactly one A2A agent: the Chief's public face.
Peers never address a bot directly.
An A2A task maps one-to-one onto a Crew Task whose origin is the peer, so there is no second lifecycle (section 6.8).
The MVP uses `SendMessage` with immediate return and then polls `GetTask` with backoff.
The first poll comes soon and the backoff has a low cap, so the delay that polling adds stays small against the task's own time.
Polling has one useful property: a self-hosted Crew that cannot be reached from the internet can still delegate out and collect results.
See [0008](decisions/0008-crew-to-crew-protocol.md).

### 3.9 Identity and trust between Crews

Two Crews trust each other through explicit pairing.
Each Crew has a signing key pair.
At pairing the two Crews exchange Agent Card URLs and public keys, and each side pins the other's key.
Every call carries a short-lived token signed by the caller, in the style of [RFC 7523](https://datatracker.ietf.org/doc/html/rfc7523), and the receiver checks it against the pinned key.
Trust is not the same as permission: each Peer Crew record carries a grant that lists the offered services, the rate, the budget and whether the owner must accept each task.
See [0009](decisions/0009-identity-and-trust.md).

### 3.10 How the Chief runs

The Chief runs in event-driven turns.
Each wake rebuilds the Chief's context from the database, handles a batch of events and ends.
A restart loses nothing, idle time costs no tokens, and context stays small.
The Chief's only tools are control-plane tools.
It has no shell, no files and no web access, so the part of the system with the most authority reads the least untrusted content.
See [0010](decisions/0010-chief-execution-model.md).

### 3.11 Model access, language and first goal domain

Every model-like call goes through the Model Gateway, which has two lanes.
The pass-through lane carries the traffic of Claude Code and the Codex CLI, signed in with the owner's own subscriptions.
The owner signs in through each vendor's own flow, and Crew runs the unmodified CLI without ever reading, copying or relaying the login.
The routed lane serves the calls Crew makes itself: chat with an API model, decision models, web search and embeddings, with the owner's API keys held only by the gateway.
The design requires no API key, so a Crew runs on subscriptions alone, and a routed capability with no configured provider is refused.
Budgets count tokens for subscription use and money for keyed calls, and reaching a plan's own limit is a reason to wait, not a failure.
The whole system is written in TypeScript.
The first scripted goals and bot templates are for research and analysis that ends in a document.
See [0016](decisions/0016-model-gateway.md) (which replaces [0011](decisions/0011-model-payment.md)), [0012](decisions/0012-language.md) and [0013](decisions/0013-first-goal-domain.md).

### 3.12 Storage

Crew stores its records in SQLite and its large content in plain files.
Each Crew has one data directory: one database file, and the files of its artifacts.
A local run needs no database service, and a Crew can be backed up, moved or deleted as a directory.
One server process owns a Crew's database file, and every write goes through it.
Each Crew has its own file, so one Crew cannot read another Crew's rows.
Scale comes from more servers that each hold some Crews, and Crews on different servers already talk through the Crew Gateway.
All access goes through one storage interface, so Postgres can sit behind it later if one Crew outgrows one writer.
See [0014](decisions/0014-storage.md).

### 3.13 A small core and packages

The core has six parts: the Crew API, the Task Service, the Supervisor, the Runtime, the Tool Gateway and the Model Gateway.
Everything else is a package on one of five extension points: `runtimes`, `tools`, `providers`, `hooks` and `files`.
What must hold after a crash, against hostile input and across a restart is core; a feature is a package.
Plan mode and to-do lists are not built, because the task tree already is the plan.
The Chief is a package too: a role file, a planning prompt template and the control-plane tool pack.
Installing a package is an owner-only action, and no package can bypass a gateway.
See [0015](decisions/0015-small-core-and-extensions.md).

## 4. Architecture

### 4.1 Overview

Figure 1. One Crew server: the six core parts, the front ends over the Crew API, and the outside services.

```mermaid
flowchart TB
  owner(["Owner"])
  peer(["Peer Crew"])
  subgraph fronts["Front ends over the one Crew API"]
    console["Crew Console"]
    cli["crew CLI and TypeScript SDK"]
    crewgw["Crew Gateway package<br/>A2A, pairing, peer grants"]
  end
  subgraph core["Core: six parts"]
    api["1. Crew API<br/>HTTP and event stream"]
    tasks["2. Task Service<br/>single write path and store"]
    supervisor["3. Supervisor<br/>job loop, timers, retries, wakes"]
    subgraph runtime["4. Runtime"]
      sandbox["Sandbox, one per run<br/>Agent Runner and a runtime package"]
      workspace["Workspace, for a bot that needs one<br/>shell and files, no login, no network"]
    end
    toolgw["5. Tool Gateway<br/>allow, ask, deny; tool credentials"]
    modelgw["6. Model Gateway<br/>routes, API keys, budgets, caches"]
  end
  store[("SQLite and files<br/>one directory per Crew")]
  tools(["MCP servers and tool packs"])
  providers(["Model vendors, decision models,<br/>search and embedding providers"])

  owner --> console --> api
  cli --> api
  peer <-->|"A2A"| crewgw --> api
  api --> tasks
  tasks -->|"commit signal"| supervisor
  supervisor -->|"start, resume, stop, wake the Chief"| sandbox
  sandbox -->|"run events"| tasks
  sandbox -->|"every tool call"| toolgw
  sandbox -->|"every model call"| modelgw
  toolgw --> workspace
  toolgw -->|"web.search"| modelgw
  toolgw --> tools
  modelgw --> providers
  tasks --> store
```

### 4.2 Core parts and front ends

Each core part has one job and one thing it is allowed to write.

| No. | Core part | Its one job | What it owns |
| --- | --- | --- | --- |
| 1 | Crew API | The one interface: HTTP commands and the resumable event stream, for every front end | Sessions and service tokens of front ends |
| 2 | Task Service | The single write path and the store for everything below, including bot specs and artifact files | Crew, Bot, Trigger, Task, Run, Event, Approval, Permission, Credential, Artifact, Memory, Package, package state, the job table |
| 3 | Supervisor | Mechanics: the job loop (the Durable Runner), starting and watching runs, timers, retries, done checks, reconciliation, waking the Chief | The Chief inbox cursor and timers |
| 4 | Runtime | Run one session of one bot in a sandbox, through the Execution Backend interface, the Sandbox Provider and the Agent Runner | Sandboxes, workspaces and volumes. Nothing durable inside a sandbox. |
| 5 | Tool Gateway | The only way to a tool, including a bot's own workspace: check permission, ask for approval, inject the credential, record the call | Tool call records |
| 6 | Model Gateway | The only way to a model-like call: pass a CLI's traffic through, route keyed calls, hold API keys, enforce budgets, record every call | Model call records, budget leases |

The front ends hold no state of their own and use only the Crew API, as Pi's four modes are front ends over one session:

- The Crew Console, which shows everything and collects goals, answers and approvals.
- The `crew` command line, which prints results as text or JSON for scripts.
- The TypeScript SDK, for programs that drive a Crew.
- The Crew Gateway package, which serves A2A calls from peers (section 6.8).

In the MVP, the six core parts are modules of one server process, not separate services.
They are separated by interfaces, so any of them can move into its own process later without a redesign.
The two gateways keep no state that cannot be rebuilt, so more copies of them can run when load requires it (section 6.11).

How the product names in the [README](../README.md) map to these parts:

- The Bot Factory is the Chief's `create_bot` tool plus the bot specs in the Task Service.
- The Crew Runtime is the Task Service, the Supervisor and the Runtime.
- The Crew Network is what paired Crews form through their Crew Gateway packages.

### 4.3 Rules that hold everywhere

1. One write path.
   Every state change is one transaction that appends an Event, updates the row and enqueues any follow-up job.
2. A row can be rebuilt from its events.
3. Every handler is idempotent, and every command from outside carries an idempotency key.
   An event from outside is stored and acknowledged before it is handled, and the source's own event id is its idempotency key.
4. Plain code reports facts, and models report judgement.
5. A bot reaches the world only through the Tool Gateway and the Model Gateway.
6. A secret never enters a model's context, a bot's workspace, an event or a package.
   The one secret in a sandbox is the vendor's login, and no tool of the model can read it (section 9.2).
   API keys live only in the Model Gateway, and tool credentials only in the Tool Gateway.
7. Content from outside (a peer, the web, a tool) is data with a label, never an instruction.
8. Unknown is not dead, and unknown is not approved.
9. No unfinished task is ever without a live owner: a run, a queue entry, a pending approval or a waiting parent.

These rules are the invariants that the plan's tests check after every scenario.

### 4.4 Latency

The time a task takes is the model's own time plus the time the system adds between steps.
The model's time belongs to the work.
The time between steps belongs to the system, and keeping it small is the first priority of the runtime.

1. A signal starts the next step, not a poll.
   A commit wakes the Supervisor and the Durable Runner directly, in the same process.
   The job table is polled only to catch what a crash left behind.
2. The Chief is not in the path between two tasks.
   It plans the tasks and their dependencies in one turn.
   Plain code then starts each task the moment its dependencies are done, and hands it the results it depends on.
3. The owner never waits behind a batch.
   A message from the owner wakes the Chief at once, and the grace period applies only to task events.
4. A quick continuation starts warm.
   When a run begins to wait or ends, its sandbox is kept for a short linger time.
   An approval that is answered quickly, or a next task for the same bot, continues without a cold start.
5. A workflow runs its steps back to back.
   The interpreter moves to the next step in the same pass, and returns to the queue only when a step must wait.
6. Work that can run at the same time does.
   Tasks with no dependency between them start together, up to the concurrency cap.
7. A model call pays no avoidable overhead.
   The Model Gateway decides a route in memory, keeps warm connections to every provider, streams the first byte as it arrives and never waits for a database write (section 6.11).
8. Every hop is measured, from events, and shown in the Console.

| Measure | From | To |
| --- | --- | --- |
| Hand-off time | The event that makes a task ready | The first model call of its run |
| Wake time | A waking event | The first model call of the Chief's turn |
| Continue time | The event a waiting task was waiting for | The next model call of its run |
| Tool overhead | A tool call reaches the Tool Gateway | The call is forwarded, when the answer is `allow` |
| Workflow step overhead | One step ends | The next step starts |
| Peer delay | The peer's task reaches a terminal state | The Chief of the calling Crew is woken |
| Model Gateway overhead | A model call reaches the Model Gateway | The upstream request is written |

Each measure has a target.
The targets are fixed from the measurements of Phase 0 and Phase 1 of the [plan](plan.md), and every later phase tests them.
The only figures this document gives before a measurement are the Model Gateway's initial targets in section 6.11, which come from published measurements of other gateways and providers and are fixed by Phase 1 and Phase 4.

Speed never buys a shortcut around the other rules.
A fast path still appends its event, checks its permission and waits for its approval.

Later, if needed: a pool of sandboxes started in advance, and A2A streaming in place of polling for peer results.

### 4.5 Extension points and packages

Figure 2. The core, its five extension points, and the packages that plug into them.

```mermaid
flowchart LR
  subgraph packages["Packages"]
    claude["backend-claude-code"]
    codex["backend-codex"]
    workflow["workflow"]
    chief["chief<br/>role, prompts, control tools"]
    memory["memory"]
    network["crew-gateway"]
    prov["providers<br/>anthropic, openai-compatible, exa"]
    skills["research skills, bot templates"]
  end
  subgraph points["Extension points"]
    xr["runtimes"]
    xt["tools"]
    xp["providers"]
    xh["hooks"]
    xf["files"]
  end
  subgraph core["Core"]
    runtime["Runtime"]
    toolgw["Tool Gateway"]
    modelgw["Model Gateway"]
    api["Crew API"]
    supervisor["Supervisor"]
  end
  claude --> xr
  codex --> xr
  workflow --> xr
  chief --> xt
  chief --> xf
  memory --> xt
  network --> xt
  network --> xh
  prov --> xp
  skills --> xf
  xr --> runtime
  xt --> toolgw
  xp --> modelgw
  xh -->|"commands only"| api
  xf -->|"role and skill files for each run"| supervisor
```

| Point | The interface a package implements | Served by |
| --- | --- | --- |
| `runtimes` | The Execution Backend interface (section 6.3) | The Runtime |
| `tools` | A tool pack or an MCP server, with a risk class and a price per tool | The Tool Gateway, which checks, records and wraps every call |
| `providers` | A Model Gateway adapter for one wire API, and route entries (section 6.11) | The Model Gateway |
| `hooks` | A subscriber to committed events that may only send Crew API commands | The Crew API, with a service token scoped to the package's grants |
| `files` | Roles, skills, prompt templates, bot templates and workflow definitions | The Supervisor, when it builds the context of a run |

The packages that ship with Crew:

| Package | Points | What it holds |
| --- | --- | --- |
| `chief` | `tools`, `files` | The Chief's role file, its planning prompt template and the control-plane tool pack (section 6.5) |
| `backend-claude-code`, `backend-codex` | `runtimes` | The two Execution Backends |
| `workflow` | `runtimes`, `files` | The workflow interpreter (section 6.9) |
| `memory` | `tools` | `search_memory` and `write_memory` over the Memory rows |
| `crew-gateway` | `tools`, `hooks` | The A2A front end, the `delegate_to_peer` tool, and polling for peer results |
| `web` | `tools` | `web.search`, served by the Model Gateway, and `web.fetch` |
| `workspace` | `tools` | The shell and file tools of a bot's workspace |
| `providers` | `providers` | Adapters for the wire APIs and search APIs the owner uses |
| `research` | `files` | Skills and bot templates for the first goal domain |

A package is an npm package with a `crew` key in its `package.json`, the way a Pi package uses a `pi` key:

```json
{
  "name": "@crew/chief",
  "version": "0.1.0",
  "crew": {
    "files": { "roles": ["roles/chief.md"], "prompts": ["prompts/plan.md"] },
    "tools": [{ "pack": "./src/control-tools.ts", "risk": "control" }]
  }
}
```

Rules for packages:

1. Installing, upgrading or removing a package is an owner-only action, pinned to a version and an integrity hash, and recorded as an event.
2. A package with only files runs no code, and it is the default form.
3. Code in a package gets a narrow host interface: a Crew API client scoped to its grants and its own key-value state in the Task Service.
   It gets no database handle and no credential value.
4. A tool never bypasses the Tool Gateway, and a model call never bypasses the Model Gateway.
5. The core reads declared capabilities, never package names.

Skills follow Pi's progressive disclosure.
A run's system prompt holds the role file and only the name and one-line description of each skill and tool; the bot loads a skill's full text with `skill.read` and a tool's full schema when it first uses it.
The prompt prefix stays the same from run to run, so provider prompt caching applies, and the context does not grow with the number of installed packages.

### 4.6 What Crew takes from Pi

[Pi](https://pi.dev/) is a minimal coding agent ([source](https://github.com/earendil-works/pi)).
Crew copies its shape, not its code, except for the provider layer `pi-ai`, which the Model Gateway uses as a library.

| Pi does this | Where in Pi | What Crew does |
| --- | --- | --- |
| A core of one loop and four tools, and a system prompt with tools below 1000 tokens | `packages/coding-agent/src/core/system-prompt.ts`, [blog](https://mariozechner.at/posts/2025-11-30-pi-coding-agent/) | Six core parts; every other feature is a package |
| Four modes as thin front ends over one `AgentSession` | `packages/coding-agent/src/modes/`, `docs/how-pi-works.md` | One Crew API under the Console, the command line, the SDK and the Crew Gateway |
| One `ExtensionAPI` with `registerTool`, `registerProvider` and event hooks | `packages/coding-agent/docs/extensions.md` | Five extension points with one manifest |
| Packages from npm or git with conventional folders | `packages/coding-agent/docs/packages.md` | Packages with a `crew` key, installed only by the owner |
| Skills loaded on demand so the prompt cache stays intact | `packages/coding-agent/docs/skills.md` | Skill and tool details loaded on demand |
| No sub-agents, plan mode, to-do lists or background shells in the core | [blog](https://mariozechner.at/posts/2025-11-30-pi-coding-agent/), [pi.dev](https://pi.dev/) | No plan mode and no to-do list: the task tree is both. Bots never create bots. |
| About forty providers on ten wire APIs, with models as JSON | `packages/ai/src/types.ts` (`KnownApi`), `docs/models.md` | The Model Gateway's route file, and `pi-ai` for the chat wire APIs |
| Virtual models that route a request to a physical model | `packages/coding-agent/docs/virtual-models.md` | Route aliases such as `chat.fast` and `search.web` |
| One append-only session file, with compaction that appends a summary | `docs/session-format.md`, `docs/compaction.md` | The Event table is the one history, and a bot's context is rebuilt from it |

Where Crew differs on purpose:

- Pi has no permission gate and runs extensions with full permissions, because one developer runs it on their own machine.
  Crew runs unattended against hostile content, so the sandbox, approvals, budgets and gateways are core, and packages get a narrow host interface.
- Pi's agent loop runs until the model stops.
  Crew's runs have budgets, stall rules and done checks owned by the Supervisor.

### 4.7 Before and after

Figure 3. Where each of the sixteen components of the earlier design went.

```mermaid
flowchart LR
  subgraph before["Before: sixteen components"]
    c1["Crew Console"]
    c2["Crew API"]
    c3["Crew Gateway"]
    c4["Chief of Staff"]
    c5["Task Service"]
    c6["Supervisor"]
    c7["Bot Registry"]
    c8["Durable Runner"]
    c9["Workflow interpreter"]
    c10["Sandbox Provider"]
    c11["Agent Runner"]
    c12["Tool Gateway"]
    c13["LLM Gateway"]
    c14["Memory Service"]
    c15["Artifact Store"]
    c16["SQLite and files"]
  end
  subgraph after["After: six core parts"]
    k1["Crew API"]
    k2["Task Service"]
    k3["Supervisor"]
    k4["Runtime"]
    k5["Tool Gateway"]
    k6["Model Gateway"]
  end
  subgraph pkgs["After: front ends and packages"]
    p1["Console, CLI, SDK"]
    p2["crew-gateway"]
    p3["chief"]
    p4["workflow"]
    p5["memory"]
  end
  c1 --> p1
  c2 --> k1
  c3 --> p2
  c4 --> p3
  c5 --> k2
  c7 --> k2
  c15 --> k2
  c16 --> k2
  c6 --> k3
  c8 --> k3
  c9 --> p4
  c10 --> k4
  c11 --> k4
  c12 --> k5
  c13 --> k6
  c14 --> p5
```

- Merged: the Bot Registry and the Artifact Store into the Task Service, because they were stores without logic; the Durable Runner into the Supervisor, because it is the Supervisor's job loop; the Sandbox Provider and the Agent Runner into the Runtime.
- Moved to packages: the Chief, the workflow interpreter, memory and the Crew Gateway.
- Replaced: the LLM Gateway by the Model Gateway, which also serves decision models, search and embeddings.
- Not built: plan mode, to-do lists, a second approval path for workflows, a separate memory service.

## 5. Data model

### 5.1 Entities

Figure 4. The entities and how they relate.

```mermaid
erDiagram
  OWNER ||--o{ CREW : owns
  CREW ||--|{ BOT : has
  CREW ||--o{ TASK : has
  CREW ||--o{ PEER_CREW : "pairs with"
  CREW ||--o{ CREDENTIAL : holds
  CREW ||--o{ MEMORY : keeps
  CREW ||--o{ PACKAGE : installs
  BOT ||--o{ TASK : "is assigned"
  BOT ||--o{ PERMISSION : "is granted"
  BOT ||--o{ TRIGGER : "is started by"
  TASK ||--o{ TASK : "has subtasks"
  TASK ||--o{ RUN : "is attempted by"
  TASK ||--o{ EVENT : records
  TASK ||--o{ APPROVAL : "waits on"
  TASK ||--o{ ARTIFACT : produces
  RUN ||--o{ EVENT : emits
  RUN ||--o{ MODEL_CALL : makes
  PEER_CREW ||--o{ TASK : "sends or receives"
  PEER_CREW ||--o{ PERMISSION : "is granted"
  CREDENTIAL ||--o{ PERMISSION : "is used through"
  CREDENTIAL ||--o{ MODEL_CALL : "pays for"
```

| Entity | What it is | Main fields |
| --- | --- | --- |
| Crew | One owner's workforce, and the unit of isolation | owner, name, public URL, signing key reference, delegation ceiling, budget, concurrency cap, status |
| Chief | The one bot of a Crew with the role `chief`, plus its inbox cursor | the Bot fields, and `last_acknowledged_event` |
| Bot | A worker with an identity | role (`chief`, `agent`, `workflow`), name, mission, backend, model, permission profile, default budget, volume reference, workflow definition and version, status (`active`, `paused`, `retired`), created by |
| Task | One unit of delegated work with its contract | section 6.1 |
| Run | One attempt to execute a Task on a backend | task, attempt number, incarnation token, backend, session reference, sandbox reference, workspace reference, state (`starting`, `running`, `suspended`, `ended`), last heartbeat, usage totals, error class |
| Event | One appended fact | section 6.2 |
| Approval | A decision that only the owner can make | task, run, requested by, action (typed), risk class, state (`pending`, `approved`, `denied`, `expired`), decided by, the owner's own words, scope (`once`, `this task`, `standing rule`) |
| Memory | One note | scope (`crew` or `bot`), bot, kind (`profile`, `fact`, `learning`), title, body, source event, trust label (`own`, `from outside`), state (`active`, `superseded`) |
| Credential | One secret, stored encrypted, never returned by any interface: a tool credential or an owner's API key for a model provider | name, kind (`tool`, `model_provider`), encrypted value, rotation data |
| Permission | One grant | subject (a bot, a permission profile or a peer), resource (a tool pattern, a credential, a memory scope, a model route alias or a peer), effect (`allow`, `ask`, `deny`), conditions (budget, rate), granted by, the approval it came from |
| Peer Crew | A paired Crew, kept by the Crew Gateway package in its package state | name, Agent Card URL, pinned public key, status (`pending`, `active`, `suspended`, `revoked`), inbound grant, outbound grant |
| Artifact | A file a task produced or received | task, name, media type, size, hash, storage reference, trust label (`own`, `from peer`, `from web`) |
| Trigger | What starts a Workflow Bot | bot, kind (`manual`, `schedule`, `webhook`, `event`), configuration, status |
| Package | An installed package | name, version, integrity hash, extension points, installed by, status (`active`, `disabled`) |
| Model call | One call through the Model Gateway | section 6.11 |

Every row carries the Crew id.
The delegation ceiling on the Crew is the most a Chief may ever grant to a bot.
Only the owner changes it.

A vendor login is not a Credential.
It is the CLI's own sign-in state, kept in a login directory that Crew mounts into sandboxes and never reads.

The Model Gateway's route file is not an entity either.
It is a plain JSON file in the Crew's data directory, changed only by the owner or by an installed package, and every change is an event.

### 5.2 Task lifecycle

Figure 5. The states of a Task.

```mermaid
stateDiagram-v2
  [*] --> queued
  queued --> running: a slot is free and dependencies are done
  queued --> rejected: refused by policy, by the owner or by the Chief
  running --> waiting: a wait begins
  waiting --> running: the awaited event arrives
  running --> completed: the done checks pass
  running --> failed: a typed failure, or retries are used up
  waiting --> failed: the wait expires
  queued --> canceled
  running --> canceled
  waiting --> canceled
  completed --> [*]
  failed --> [*]
  canceled --> [*]
  rejected --> [*]
```

- `waiting` always says what it waits on: `owner_approval`, `owner_input`, `requester_input`, `subtasks`, `peer`, `budget`, `quota` or `timer`.
- A waiting task holds no running sandbox and no running workspace once its linger time has passed (section 4.4).
- `failed` always carries a typed outcome: `stalled`, `interrupted`, `budget`, `provider_error`, `denied`, `expired` or `checks_failed`.
- A terminal state is written exactly once and never changes.
  A follow-up is a new task that points at the old one.

## 6. Key contracts

These are the interfaces the plan freezes, phase by phase.
They are shown here in a neutral form.
The real definitions will be JSON Schema and OpenAPI files in this repository.

### 6.1 The Task contract

```json
{
  "id": "task_12",
  "crew_id": "crew_a",
  "root_id": "task_10",
  "parent_id": "task_10",
  "origin": { "kind": "chief", "ref": "turn_17" },
  "assignee_bot_id": "bot_research",
  "title": "Compare three vendors",
  "intent": "The requester's own words, copied and never rewritten",
  "spec": "What to do and what is out of scope",
  "inputs": [{ "artifact_id": "art_9" }],
  "done_when": [
    { "check": "artifact_exists", "name": "comparison.md" },
    { "check": "statement", "text": "Every claim has a source link" }
  ],
  "authority": {
    "tools": ["web.search", "web.fetch"],
    "token_cap": 200000,
    "may_delegate": false
  },
  "depends_on": [],
  "idempotency_key": "turn_17:call_3",
  "state": "queued",
  "waiting_on": null,
  "outcome": null,
  "result": null
}
```

- `origin.kind` is one of `owner`, `chief`, `bot`, `trigger` or `peer`.
  It is written once at the root and copied down, never changed.
- `intent` keeps the requester's words exactly.
- `done_when` holds checks the Supervisor can run by itself (an artifact exists, a schema validates, a command exits with zero) and statements for the reviewer of the result.
- `authority` can only narrow what the bot's own permissions allow.
  It can never widen them.
- A subtask may not be assigned to a bot that is already an ancestor in the same tree, and depth is capped.

### 6.2 The Event envelope

```json
{
  "seq": 48213,
  "crew_id": "crew_a",
  "task_id": "task_12",
  "run_id": "run_3",
  "type": "task.state_changed",
  "actor": { "kind": "supervisor" },
  "payload": { "from": "running", "to": "waiting", "waiting_on": "owner_approval", "approval_id": "apr_5" },
  "trace_id": "the id of the root goal",
  "idempotency_key": "run_3:incarnation_2:17"
}
```

| Group | Event types |
| --- | --- |
| Task | `task.created`, `task.state_changed`, `task.message_sent`, `task.message_acknowledged` |
| Run | `run.started`, `run.output`, `run.tool_called`, `run.usage`, `run.suspended`, `run.lost`, `run.ended` |
| Approval | `approval.requested`, `approval.decided`, `approval.expired` |
| Bot | `bot.created`, `bot.updated`, `bot.paused`, `bot.retired` |
| Chief | `chief.turn_started`, `chief.turn_ended` |
| Peer | `peer.paired`, `peer.task_received`, `peer.task_sent`, `peer.result_received`, `peer.call_refused` |
| Guard | `budget.exceeded`, `policy.denied`, `reconciler.repaired` |
| Model | `run.model_called`, `run.model_returned` |
| Package | `package.installed`, `package.removed`, `routes.changed` |

`seq` is a sequence per Crew, so a reader can resume from any point and detect a gap.
Heartbeats update the Run row and are not stored as events.
Events from a run are accepted only when their incarnation token is the current one.

### 6.3 The Execution Backend interface

```ts
interface ExecutionBackend {
  describe(): Capabilities                         // resume, approvals, usage: declared, never guessed
  start(run: RunSpec): Promise<SessionRef>         // begin a session from the task brief
  send(s: SessionRef, m: InboxMessage): Promise<"delivered" | "refused" | "unknown">
  interrupt(s: SessionRef): Promise<void>          // stop the current turn, keep the session
  resume(s: SessionRef, run: RunSpec): Promise<SessionRef>  // continue after a loss or a wait
  stop(s: SessionRef): Promise<void>               // end the session and free its resources
  events(s: SessionRef): AsyncIterable<RunEvent>   // the one normalized stream
}

type RunEvent =
  | { type: "started" }
  | { type: "output"; text: string }
  | { type: "tool_call"; tool: string; outward: boolean }
  | { type: "tool_result"; ok: boolean }
  | { type: "approval_request"; action: Action }
  | { type: "usage"; tokens: number; cost: number | null }
  | { type: "turn_ended" }
  | { type: "completed"; result: Result }
  | { type: "failed"; error_class: ErrorClass }
```

- Messages (`send`) and lifecycle control (`interrupt`, `resume`, `stop`) are separate on purpose.
- `send` may answer `unknown`, and the caller must not send again blindly.
- Rules read capabilities, never backend names.
  A missing capability that a task needs means the run is refused, not degraded.
- `cost` is null for a run on a subscription login, because a plan has no price per call.
- A runtime package implements this interface.
  The workflow interpreter is one: its session is a workflow run, its events are step results, and it declares `messages` and `interrupt` as unsupported.
- The run's spec carries the Model Gateway and Tool Gateway addresses and a run token for each, never an API key.

### 6.4 The Sandbox Provider interface

```ts
interface SandboxProvider {
  ensureVolume(botId: string): Promise<VolumeRef>   // the bot's session files and workspace files, kept between runs
  start(spec: SandboxSpec): Promise<SandboxRef>     // image, volume, run token, network policy, limits
  status(ref: SandboxRef): Promise<"running" | "exited" | "missing" | "unknown">
  stop(ref: SandboxRef): Promise<void>
  list(crewId: string): Promise<SandboxRef[]>       // for reconciliation
}
```

`unknown` means the provider could not answer.
The Supervisor never relaunches on `unknown`; it asks again later.
A workspace is started through the same interface, with a spec that mounts the bot's workspace files, no login and no network.

### 6.5 The Chief's tools

These tools are the control-plane tool pack of the `chief` package, plus `write_memory` and `search_memory` from the `memory` package and `delegate_to_peer` from the `crew-gateway` package.
The Tool Gateway grants them only to the bot whose role is `chief`, so no other bot can plan, create bots or delegate, whatever package it uses.

| Tool | What it does | Guard in plain code |
| --- | --- | --- |
| `read_state` | Read tasks, bots, events, approvals and peers | Scoped to this Crew |
| `create_bot`, `update_bot`, `retire_bot` | Manage Agent Bots and Workflow Bots | Permissions must stay inside the delegation ceiling. Caps per turn and per Crew. A bot with unfinished work cannot be retired. |
| `create_task` | Delegate work with a full contract | Idempotent by turn and call index. Depth and count caps per goal. |
| `message_task` | Send a note to a running task | Stored first, then delivered, then acknowledged |
| `cancel_task` | Stop a task and its subtasks | Cascades down the tree |
| `ask_owner` | Put one decision in front of the owner | Creates an Approval of the kind `decision` |
| `tell_owner` | Report an outcome with evidence | Links to tasks and artifacts are added by code, not typed by the model |
| `set_follow_up` | Ask to be woken at a later time, with a note to itself | The timer is a job in the job table, with a cap on open follow-ups. The Chief never waits inside a turn. |
| `write_memory`, `search_memory` | Keep and find Crew memory | Scope rules of section 3.7 |
| `delegate_to_peer` | Ask a paired Crew for one of its offered services | Outbound grant, budget, and the owner's approval where the grant requires it |

There is no `approve` tool.
The Chief cannot approve anything.

### 6.6 The Chief inbox and wake protocol

The Chief is woken by an event only when a judgement is needed:

- the owner sent a message;
- a task reached a terminal state;
- a task waits on a question the Chief may answer;
- the Supervisor gave up on automatic recovery;
- the reconciler found a task with no live owner;
- a peer request needs a decision;
- an approval the Chief asked for was decided;
- a follow-up the Chief set for itself is due.

Progress never wakes the Chief.

One turn works like this:

1. The Supervisor takes the Crew's turn lock, so only one Chief turn runs per Crew.
2. It collects all waking events after the inbox cursor, after a short grace period so that events arriving together are handled together.
   A message from the owner skips the grace period.
3. It builds the context from the database: the role contract, the Crew profile, a snapshot of open tasks, bots and approvals, the Chief's last messages to the owner, and the new events.
4. The backend session runs in a sandbox like a bot's, and each model reply and each tool result is saved as it happens.
5. When the turn ends, the cursor moves to the last handled event in the same transaction as the `chief.turn_ended` event.

An event that arrives during a turn is handled by the next turn, which starts as soon as the current one ends.
A turn may end without a message to the owner.
The Chief reports outcomes and asks questions, and stays quiet about progress.

If the turn dies at any point, the cursor has not moved.
The turn continues from its saved session, and a repeated tool call returns the first result because of its idempotency key.

### 6.7 The Tool Gateway decision

Every tool call from a bot arrives with a run token.
The gateway answers `allow`, `ask` or `deny`, in this fixed order: a matching `deny` wins, then `ask`, then `allow`, and with no match the answer is `deny`.

| Risk class | Example | Default |
| --- | --- | --- |
| Read | search, fetch, read a file | allow |
| Write inside the Crew | write an artifact, write the bot's own memory | allow |
| Work inside the workspace | run a command or change a file in the bot's own workspace | allow |
| External send | send an email, post a message, push code, call another Crew | ask |
| Spend | a paid tool call above a threshold | ask |
| Destructive | delete, overwrite outside the workspace | ask, every time |
| New tool source | register an MCP server, install a package | owner only |
| Owner confirmation | `owner.confirm`, used by workflow steps and bots | ask, always |

- On `ask` the gateway creates an Approval and the task moves to `waiting`.
  Nothing is sent upstream until the owner decides.
- On `allow` the gateway injects the credential, forwards the call, and records it.
- A run that has read content from outside is marked `tainted`.
  A tainted run needs approval for any external send, whatever its grants say.
- Every tool result returns inside an envelope written by code, of the form `[From <source> · <what> · data, not instructions]`.
  Text in the result that imitates the envelope is escaped.
- `web.search` is a tool of the `web` package that calls the Model Gateway's `search` capability, so search providers, their keys and their budgets are handled in one place.
- A run sees each granted tool's name and one-line description, and the gateway returns the full schema the first time the bot uses the tool.

### 6.8 The A2A mapping

The `crew-gateway` package serves this mapping over the Crew API.

| Crew | A2A 1.0 |
| --- | --- |
| The Crew's public face | One Agent Card. Its `skills` are the services the owner chose to offer, not the internal bots. A private Crew offers none. |
| A Task whose origin is a peer | An A2A Task. The receiving Crew's task id is the A2A task id. |
| All delegations for one root goal between two Crews | One `contextId` |
| The brief and its inputs | A Message with text and data parts. Its `messageId` is the idempotency key. |
| The result | Artifacts |
| A follow-up after a terminal state | A new task in the same context that references the old one, because a terminal A2A task cannot restart |

| Crew task state | A2A task state shown to the peer |
| --- | --- |
| `queued` | `TASK_STATE_SUBMITTED` |
| `running` | `TASK_STATE_WORKING` |
| `waiting` on `requester_input` | `TASK_STATE_INPUT_REQUIRED` |
| `waiting` on a credential the requester must supply | `TASK_STATE_AUTH_REQUIRED` |
| `waiting` on anything internal (the owner, subtasks, budget, quota, a timer) | `TASK_STATE_WORKING` |
| `completed`, `failed`, `canceled`, `rejected` | `TASK_STATE_COMPLETED`, `TASK_STATE_FAILED`, `TASK_STATE_CANCELED`, `TASK_STATE_REJECTED` |

Internal waits are shown as working, because how a Crew decides is not the peer's business.

Pairing is a Crew extension, because A2A defines none:

1. Owner A creates an invite: a one-time code with a short life.
2. Owner A gives the code to Owner B outside the system.
3. Crew B calls Crew A's pairing endpoint with the code, its own Agent Card URL and its public key.
4. Crew A checks the code, fetches B's card and shows Owner A who is asking.
5. Owner A confirms, and both sides store a Peer Crew record with the pinned key and an empty grant.
6. Each owner sets the grant for the other side: offered services, rate, budget, and whether each task needs the owner's acceptance.

Every later call carries `A2A-Version: 1.0` and a short-lived token signed by the caller.
The receiver checks the signature against the pinned key, the audience, the expiry and that the token id was not seen before.

### 6.9 The Workflow definition

```json
{
  "name": "weekly-competitor-digest",
  "version": 3,
  "trigger": { "kind": "schedule", "cron": "0 8 * * 1" },
  "inputs": { "sites": ["https://a.example", "https://b.example"] },
  "steps": [
    { "id": "fetch", "kind": "for_each", "over": "inputs.sites",
      "do": { "kind": "tool", "tool": "web.fetch", "args": { "url": "{{item}}" }, "retry": { "max": 3 } } },
    { "id": "summarize", "kind": "agent", "bot": "bot_research",
      "brief": "Summarize what changed since the last digest", "inputs": ["fetch"] },
    { "id": "changed", "kind": "branch", "if": "summarize.result.changed == true",
      "then": ["confirm", "send"], "else": [] },
    { "id": "confirm", "kind": "tool", "tool": "owner.confirm", "args": { "ask": "Send this digest to the team?" } },
    { "id": "send", "kind": "tool", "tool": "email.send", "args": { "body": "{{summarize.result.text}}" } }
  ]
}
```

- Five step kinds: `tool`, `agent`, `branch`, `for_each`, `wait`.
- A step that needs the owner is a `tool` step on `owner.confirm`, whose grant is always `ask`, so a workflow waits on the same Approval as a bot.
- Steps named in a branch run only when that branch is selected, and other top-level steps run in order.
- A `tool` step goes through the Tool Gateway like any bot call.
- An `agent` step creates a normal Task for an Agent Bot and waits for its result.
- A run pins the definition version it started with, so editing a definition never changes a run in flight.
- A workflow with no `agent` step uses no model at all.

### 6.10 The Crew API

| Call | Purpose |
| --- | --- |
| `POST /crews` | Create a Crew with its Chief |
| `POST /crews/{crew}/goals` | State a goal. It becomes a root Task assigned to the Chief. |
| `POST /crews/{crew}/messages` | Talk to the Chief |
| `GET /crews/{crew}/tasks`, `GET /tasks/{task}` | Read tasks, with their runs, events and artifacts |
| `GET /crews/{crew}/events?after={seq}` | The event stream. It resumes from any sequence number. |
| `POST /tasks/{task}/cancel` | Stop a task |
| `POST /approvals/{approval}/decision` | Approve or deny, with the owner's own words |
| `GET /crews/{crew}/bots`, `POST /bots/{bot}/pause` | See and pause bots |
| `POST /crews/{crew}/peers/invites`, `POST /crews/{crew}/peers/{peer}/grant` | Pair and set grants, served by the `crew-gateway` package |
| `GET /crews/{crew}/packages`, `POST /crews/{crew}/packages` | List and install packages. Owner only. |
| `GET /crews/{crew}/routes`, `PUT /crews/{crew}/routes` | Read and replace the Model Gateway's route file. Owner only. |
| `POST /runs/{run}/events` | Internal: the Agent Runner reports events in batches, using its run token |

The event stream is always served from the Event table.
A live connection is only a faster way to read it, never the only copy.

### 6.11 The Model Gateway

The Model Gateway is the only way to a model-like call.
It has two lanes, behind one address.

| Lane | Who calls | What it does | Credential |
| --- | --- | --- | --- |
| Pass-through | Claude Code and the Codex CLI inside a sandbox | Forwards each request to the vendor byte for byte, checks the run token and the budget, counts usage. It never routes. | The owner's subscription login, inside the CLI only |
| Routed | Agent Bots on an API runtime, the Supervisor, the `web` package, server code that asks a decision model | Chooses a provider by route, falls back, caches, hedges, enforces budgets in money and tokens | The owner's API keys, held only by the gateway |

A call on the routed lane uses one request, with an OpenAI-compatible body and a typed `capability`:

```json
{
  "capability": "search",
  "model": "search.web",
  "input": { "query": "pricing changes at a.example this week", "max_results": 5 },
  "stream": false,
  "route": { "max_latency_ms": 1500, "max_cost_usd": 0.01, "region": "eu" },
  "cache": "allow",
  "idempotency_key": "run_3:incarnation_2:call_9"
}
```

- `POST /v1/calls` takes this request for every capability: `chat`, `decision`, `search` and `embed`, and later `speech` and `image`.
- `POST /v1/chat/completions` and `POST /v1/embeddings` accept the OpenAI shape and map onto the same request, so any OpenAI client works.
- `model` is either an alias from the route file, such as `chat.fast`, `decide.small` or `search.web`, or a direct `provider/model`.
- Errors are typed: `budget_exceeded`, `rate_limit` with a retry time, `timeout`, `provider_error`, `not_configured`, `denied`.

The route file is per Crew, plain JSON, in the style of Pi's `models.json`:

```json
{
  "version": 7,
  "providers": {
    "anthropic": { "api": "anthropic-messages", "base_urls": { "us": "https://api.anthropic.com" }, "credential": "cred_anthropic" },
    "exa": { "api": "exa-search", "base_urls": { "us": "https://api.exa.ai" }, "credential": "cred_exa" },
    "perplexity": { "api": "perplexity-search", "base_urls": { "us": "https://api.perplexity.ai" }, "credential": "cred_pplx" }
  },
  "aliases": {
    "chat.fast": { "capability": "chat", "objective": "latency", "candidates": ["anthropic/claude-haiku-4-5"] },
    "decide.small": { "capability": "decision", "objective": "latency", "candidates": ["anthropic/claude-haiku-4-5"], "deadline_ms": 800 },
    "search.web": { "capability": "search", "objective": "latency", "candidates": ["perplexity/search", "exa/instant"], "hedge": true, "deadline_ms": 1500 }
  }
}
```

The providers and models in this file are examples, not a choice.
A provider whose wire API is the same as the caller's gets the request with only the model name changed.
A provider with a different wire API gets a request translated by `pi-ai`, the provider layer of Pi.

How a route is chosen, in memory and without a database read:

1. Resolve the alias to its candidates.
2. Drop the candidates the caller's grant does not allow, those outside the requested region, those whose circuit is open, and those whose context window is too small.
3. Order the rest by the alias objective: measured latency (a moving p50 and p95 per provider and model, from the gateway's own calls), price, or the listed order.
4. Keep a conversation on the provider it started on while that provider is healthy, so the provider's prompt cache keeps hitting.
5. Reserve the worst-case cost of the call from the Crew's budget lease.
6. Send to the first candidate, and fall back to the next only before the first byte arrives: refused connection, `429`, `5xx`, or the time-to-first-byte deadline.
   At most three attempts share one deadline, and the gateway never switches provider after the first byte.

An alias may name a decision model as its router (`auto`), with a deadline of 150 ms; past it, the listed order is used.

What keeps it fast:

- Warm keep-alive connections to every configured provider, opened at start, with HTTP/2 where the provider offers it.
- Streams are passed on chunk by chunk, never buffered.
- Search, embedding and decision calls are hedged: when the first candidate passes its own p95, the next one is sent as well, the first answer wins and the other is canceled.
  Chat calls are never hedged, because they would pay twice.
- Provider prompt caching is turned on for every chat call, and the stable prompt prefix of section 4.5 makes it hit.
- An exact-match cache per Crew serves embeddings, search with a short life, and decisions at temperature 0.
  Chat answers are never cached.
- Budgets are held as leases: a gateway worker takes a slice of a Crew's remaining budget in one transaction and spends it in memory, so no call waits on the database.
- Call records and events are written in batches after the response, off the hot path.

Initial targets, measured on the gateway's own path and on provider time:

| Measure | p50 | p95 | p99 |
| --- | --- | --- | --- |
| Gateway overhead, routed lane, before the upstream request is written | 1 ms | - | 5 ms |
| Time to first token added by the gateway | - | 2 ms | - |
| Answer from the exact cache | - | - | 2 ms |
| Next attempt after a failed first attempt | - | - | 5 ms |
| `decide.small`, whole call | 300 ms | 800 ms | - |
| `search.web` with hedging, whole call | 400 ms | 1000 ms | - |
| `chat.fast` first token, prompt under 8k tokens | 600 ms | 1200 ms | - |

The first four are the gateway's own cost and are tests from Phase 4 on.
The last three depend on providers, so they are checked against each configured provider and reported, not asserted.
The sources of these figures are in [0016](decisions/0016-model-gateway.md).

How it scales:

- Gateway workers keep no state that cannot be rebuilt: route file, health, latency figures and leases all come back after a restart.
- The sum of the leases never exceeds the remaining budget, so many workers share one budget without Redis or a shared cache.
- Each provider's rate limit is split across workers and shrinks after a `429`.
- A circuit opens after five failures in a row, or half of the last twenty calls failing within thirty seconds, and lets one probe through after fifteen seconds.
- A per-Crew cap on calls in flight protects other Crews, and a short bounded queue answers `rate_limit` with a retry time when it is full.

Each call leaves one call record: the call, run and task ids, capability, alias and route file version, provider and model, each attempt with its outcome and timings, whether it hedged or hit the cache, input, output, cache-read and cache-write tokens, cost, and the budget it was charged to.
No request body, response body or header is ever logged.

Credentials stay in the gateway.
API keys are Credential rows, decrypted only in the gateway's memory when a call needs them.
A sandbox holds a run token whose audience is `model`, and server code holds a service token, so a stolen token cannot read a key and stops working when its run ends.

## 7. Main flows

### 7.1 Goal to plan to bots to results

Figure 6. From a goal to an outcome.

```mermaid
sequenceDiagram
  autonumber
  actor Owner
  participant API as Crew API
  participant Tasks as Task Service
  participant Supervisor
  participant Chief
  participant Runner as Durable Runner
  participant Bot as Agent Runner in sandbox
  participant ToolGateway as Tool Gateway
  Owner->>API: State the goal
  API->>Tasks: Create the root task, assigned to the Chief
  Tasks->>Supervisor: Event: goal created
  Supervisor->>Chief: Start a turn with the new events and a state snapshot
  Chief->>Tasks: create_bot for each role the plan needs
  Chief->>Tasks: create_task for each piece, with contract and dependencies
  Chief->>Owner: tell_owner: the plan
  Supervisor->>Runner: Start a run for every task that is ready
  Runner->>Bot: Start the sandbox with the brief
  Bot->>ToolGateway: Tool calls
  ToolGateway-->>Bot: allow, ask or deny, and results as labelled data
  Bot->>Tasks: Events: output, tool calls, usage, heartbeat
  Bot->>Tasks: Result and artifacts
  Supervisor->>Tasks: Done checks pass, task completed
  Supervisor->>Chief: Start a turn with the finished tasks
  Chief->>Tasks: Follow-up tasks, or close the goal and write a learning
  Chief->>Owner: tell_owner: the outcome with evidence
```

Notes on the steps:

- Steps 5 and 6: the Chief's turn ends after it has delegated.
  The Chief does not wait or poll.
- Step 7: if the plan needs more than the Crew's caps or ceiling allow, the Chief uses `ask_owner` instead and the plan waits for the owner.
- Step 8: tasks with unfinished dependencies stay `queued`.
  Tasks beyond the concurrency cap also stay `queued`.
- Steps 10 and 11: an `ask` answer creates an Approval and the task waits; after the linger time the sandbox is stopped and the session is kept.
- Step 12: these events are facts sent by the Agent Runner, not something the model has to remember to say.
- Step 14: a result that fails its checks is sent back to the bot once with the reason, and then fails as `checks_failed`.
- Step 15: several tasks that finish close together are handled in one Chief turn.

### 7.2 Failure and recovery

Figure 7. A sandbox is lost in the middle of a run.

```mermaid
sequenceDiagram
  autonumber
  participant First as Agent Runner, attempt 1
  participant Tasks as Task Service
  participant Supervisor
  participant Sandboxes as Sandbox Provider
  participant Second as Agent Runner, attempt 2
  participant Chief
  First->>Tasks: Events and heartbeats
  Note over First: The sandbox dies
  Supervisor->>Supervisor: Timer: no heartbeat within the limit
  Supervisor->>Sandboxes: Ask the status of the sandbox
  Sandboxes-->>Supervisor: missing. If the answer is unknown: wait and ask again
  Supervisor->>Tasks: Event run.lost, new attempt with a new incarnation token
  Supervisor->>Tasks: Read the tool-call events of the lost attempt
  alt no outward action was left unconfirmed
    Supervisor->>Sandboxes: Start a sandbox on the same bot volume
    Sandboxes->>Second: Resume the saved session, with a note to check what was already done
    First--xTasks: A late event from attempt 1 is rejected by its token
    Second->>Tasks: Result and artifacts, task completed
  else an outward action may have happened, or the same failure repeats
    Supervisor->>Tasks: Stop retrying, mark the task as needing judgement
    Supervisor->>Chief: Wake with the evidence
    Chief->>Tasks: Re-plan, reassign, or ask_owner
  end
```

Notes on the steps:

- Step 4: `unknown` never leads to a relaunch.
  An instrument that cannot answer is not proof that the work died.
- Step 6: the Tool Gateway records every outward call before it forwards it and again when it returns.
  A recorded call with no recorded return is "unconfirmed".
  This is read from records, never from what the model says it did.
- Steps 7 and 8: the session files and the workspace are on the bot's volume, so a new sandbox can resume the same session.
- Step 9: the incarnation token makes a slow or revived old attempt harmless.
- Steps 11 to 13: automatic recovery is bounded.
  One resume per loss, and the same error class twice ends it.

The other two losses need no diagram:

- The server process dies.
  Sandboxes keep running and the Agent Runner buffers and retries its events.
  On start, the queue redelivers unfinished jobs, and the reconciler compares running Run rows with the sandbox list: a sandbox with no run and no linger time left is stopped, a run with no sandbox goes through the flow above.
- The Chief's turn dies.
  The inbox cursor did not move, so the turn continues from its saved session (section 6.6).

### 7.3 Crew-to-Crew delegation

Figure 8. Crew A delegates a task to Crew B, after the two Crews were paired.

```mermaid
sequenceDiagram
  autonumber
  participant ChiefA as Chief A
  participant GatewayA as Crew Gateway A
  actor OwnerA as Owner A
  participant GatewayB as Crew Gateway B
  actor OwnerB as Owner B
  participant TasksB as Task Service B
  participant GuestB as Guest bot in sandbox B
  ChiefA->>GatewayA: delegate_to_peer: service, brief, inputs, budget
  GatewayA->>OwnerA: Approval, if the outbound grant requires it
  OwnerA-->>GatewayA: Approved
  GatewayA->>GatewayB: A2A SendMessage with a signed token and a messageId, return immediately
  GatewayB->>GatewayB: Check the signature against the pinned key, then the inbound grant
  GatewayB->>TasksB: Create a task with origin peer A and the guest profile
  GatewayB-->>GatewayA: A2A Task in state submitted
  GatewayB->>OwnerB: Approval, if the inbound grant requires acceptance
  OwnerB-->>GatewayB: Accepted
  TasksB->>GuestB: Run under the guest profile: no Crew memory, only granted tools
  GuestB->>TasksB: Result and artifacts
  GatewayA->>GatewayB: A2A GetTask, repeated with backoff
  GatewayB-->>GatewayA: Task completed, with artifacts that passed the outbound filter
  GatewayA->>ChiefA: Store the artifacts as "from peer" and wake the Chief with labelled data
  ChiefA->>OwnerA: tell_owner: the outcome
```

Notes on the steps:

- Step 2: by default the first delegation to a new peer needs the owner's approval, and the owner can then make it a standing rule for that peer and service.
- Step 4: the `messageId` is the idempotency key.
  If Crew A dies before it stores the answer and sends again, Crew B returns the same task.
  The message metadata carries the trace id of Crew A's root goal, so both Consoles can show the linked work.
- Step 5: a call that fails either check is refused and recorded as `peer.call_refused`.
- Step 6: on both sides the delegation is a normal Task.
  On Crew A it waits on `peer`, and on Crew B its origin is `peer`.
  Each Console shows it in the same task tree as everything else.
- Step 9: if Owner B declines, the A2A task becomes `rejected`.
- Step 10: the guest profile is described in section 9.5.
- Step 12: polling is a timer job with backoff and an overall limit.
  When the limit passes, Crew A cancels the remote task and wakes its Chief.
- Step 14: the Crew Gateway appends an event, and the Supervisor wakes the Chief in the usual way.

### 7.4 A call through the Model Gateway

Figure 9. One call on the routed lane, with its failure paths.

```mermaid
sequenceDiagram
  autonumber
  participant Caller as Bot, web tool or Supervisor
  participant MG as Model Gateway
  participant Tasks as Task Service
  participant A as Provider A
  participant B as Provider B
  Caller->>MG: POST /v1/calls with a run token, capability and alias
  MG->>MG: Check the token and the grant, resolve the alias, filter and order candidates
  MG->>MG: Reserve the worst-case cost from the Crew's budget lease
  alt Lease used up
    MG->>Tasks: Take a new lease in one transaction
    Tasks-->>MG: A new slice, or refused
  end
  alt Budget used up or unreadable
    MG-->>Caller: budget_exceeded, nothing sent upstream
  else Budget reserved
    MG->>MG: Exact cache lookup for search, embed and decision
    MG->>A: Request on a warm pooled connection
    alt First byte before the deadline
      A-->>MG: Stream
      MG-->>Caller: Chunks as they arrive
    else Provider A down, 429 or 5xx before the first byte
      MG->>B: Next candidate, within the same deadline
      B-->>MG: Stream
      MG-->>Caller: Chunks as they arrive
    else Search slower than Provider A's p95
      MG->>B: Hedge the same search to the next candidate
      B-->>MG: Results first
      MG->>A: Cancel the slower request
      MG-->>Caller: Results from Provider B
    else Every candidate fails or the deadline passes
      MG-->>Caller: timeout or provider_error, with a retry time
    end
    MG->>Tasks: Settle the reservation and write the call record, in a batch
  end
```

- Steps 1 to 3 happen in memory, and the gateway's own overhead target covers them.
- Steps 4 and 5 happen only when the worker's slice of the budget is spent, and not on every call.
- Step 6: a call that the budget cannot cover is refused before anything is sent, and the task moves to `waiting` on `budget`, as in section 8.
- Step 7: a cache hit answers at once and skips steps 8 to 18.
- Steps 11 to 13: a fallback happens only before the first byte, so a caller never receives a mix of two providers' answers.
  The failure counts toward Provider A's circuit, and an open circuit removes it at step 2 for later calls.
- Steps 14 to 17: only search, embed and decision calls are hedged, and the hedge is charged to the same reservation.
- Step 18: the caller gets a typed error and decides what to do, and a run's retry follows section 8.
- Step 19 is written after the answer, so it never delays the caller.
- On the pass-through lane only steps 1, 3, 8, 9, 10 and 19 apply, with the vendor in place of Provider A and no fallback, because the CLI and its login pick the provider.

## 8. Failure modes and recovery

| Failure | How it is detected | What happens without a model | When a judgement is needed |
| --- | --- | --- | --- |
| A sandbox dies | No heartbeat, then the provider says `missing` or `exited` | One resume of the same session on the same volume | After the second loss with the same cause |
| A sandbox's status cannot be read | The provider says `unknown` | Wait and ask again. Never relaunch. | If it stays unknown past a limit |
| The server process dies | - | The queue redelivers jobs and the reconciler repairs runs | Never, if the invariants hold after repair |
| The database cannot be written, for example on a full disk | Every write fails | Everything stops safely. Agent Runners buffer events up to a bound, then pause their bots. | The operator is alerted |
| The model provider fails or limits the rate | An error class from the backend, or from the Model Gateway on the routed lane | On the routed lane, the Model Gateway falls back to the next candidate before the first byte and opens the provider's circuit after repeated failures. On the pass-through lane, the run retries with capped backoff. A refused login or a malformed request is not retried. | When the retry budget is used up. Another backend is used only if the bot spec lists it. |
| A search or embedding provider is slow | Its call passes the provider's measured p95 | The Model Gateway hedges to the next candidate and keeps the first answer | Never, unless every candidate fails |
| The plan's usage limit is reached | The vendor's answer, with the reset time when it gives one | No retry. Tasks on that login move to `waiting` on `quota`, and a timer continues them after the reset. | If the limit does not clear, the owner is told |
| A vendor login has expired or was revoked | An authentication error from the backend | No retry. Tasks on that vendor wait on `owner_input`, and the Console asks the owner to sign in again. | The owner signs in |
| A bot loops or stalls | Two turns in a row with no successful tool call, or the same error three times, or silence past the limit | One nudge message, then an interrupt, then `failed` with the outcome `stalled` | The Chief is woken with the evidence |
| A bot says it is done but is not | The done checks fail | One round of feedback to the bot, then `failed` with `checks_failed` | The Chief decides to rework or reassign |
| An outward action is cut in the middle | A recorded call with no recorded return | No rerun. The task is marked `interrupted`. | Always. The owner may need to check the outside world. |
| The same command arrives twice | A unique idempotency key | The first result is returned | Never |
| The Chief's turn dies | The cursor did not move | The turn continues from its saved session | Never |
| The Chief plans too much | Caps on bots, tasks per goal, depth and budget | The extra request is refused with a typed reason the Chief can read | The Chief asks the owner to raise a cap |
| An approval is never answered | A timer | A reminder, then the wait continues. Nothing is ever approved by time passing. | The owner decides. An approval may be set to expire into `denied`. |
| A budget is reached | The Model Gateway refuses the next call, or the Tool Gateway the next paid tool call | The task moves to `waiting` on `budget` | The owner raises the cap or cancels |
| A package fails to load or its hook keeps failing | The load error, or the same hook job failing repeatedly | The package is disabled and the core runs without it. Its hook jobs move to the dead-letter list. | The owner is told and decides whether to remove it |
| The route file is invalid | Schema validation when it is changed | The change is refused and the previous version stays in use | The owner fixes it |
| A peer does not answer | Polling passes its limit | Best-effort cancel, then `failed` with `expired` | The Chief chooses another way |
| A peer sends too much | Rate and budget on the peer's grant | New tasks are answered with `rejected` | The owner may suspend the peer |
| A peer or a web page sends hostile content | It cannot be detected reliably | It is contained: section 9.5 | The owner sees every approval the content tried to trigger |
| One event cannot be handled | The same job fails repeatedly | It moves to a dead-letter list and the queue continues | The operator is alerted |
| A task has no live owner | The reconciler's invariant check | It is repaired where the rule is clear | Otherwise the Chief is woken |
| The Console loses its connection | - | It reads again from its last sequence number | Never |
| A deploy happens while tasks wait | - | Waiting tasks are rows, so nothing is replayed | Never, while new code can read old rows |

Two rules keep recovery honest:

1. Delivery is at least once, and every handler is idempotent.
   The design does not claim exactly-once execution.
2. Storage follows the rule that what the new version writes, the previous version can read.

## 9. Security and permissions

### 9.1 Who is trusted with what

| Party | Trusted to | Not trusted to |
| --- | --- | --- |
| Owner | Decide everything in their Crew | - |
| Chief | Plan and delegate inside the delegation ceiling | Approve, widen its own ceiling, see secrets |
| Bot | Work inside its grants and its sandbox | Reach anything except through the gateways |
| Tool or MCP server | Do what its description says, once the owner registered it | Give instructions. Its output is data. |
| Peer Crew | Ask for the services its grant lists | Anything else. Its content is data. |
| Package | Do what its manifest declares, through the host interface | Hold a credential, open the database, bypass a gateway, install another package |

### 9.2 Credential isolation

- Tool secrets and the owner's API keys for model providers are stored encrypted and are used only by the two gateways: tool secrets by the Tool Gateway, API keys by the Model Gateway.
- A sandbox receives a run token.
  The token is short-lived, bound to one run, and useful only at the gateways.
- A vendor login is the one secret that sits in a sandbox, because the vendor's CLI must hold its own login.
  The owner creates it through the vendor's own sign-in flow.
  It lives in a login directory outside the database and outside every bot volume, and Crew never reads, copies or relays it.
- The CLI runs with its built-in tools off, so the model has no tool that reads the sandbox's files or environment.
  A bot's own code runs in its workspace, which holds no secret and has no network.
- Model calls from a sandbox go to the Model Gateway.
  On the pass-through lane it passes them to the vendor unchanged and does not keep the login; on the routed lane it adds the API key itself.
  The sandbox cannot choose where the call goes.
- Tool calls go to the Tool Gateway, which adds the credential for that tool.
- A tool that needs the owner to sign in uses MCP's URL-mode elicitation, so the secret is typed into the provider's own page and never into a chat.
- Registering a new tool source or installing a package is an owner-only action, because a tool's description and a package's files are themselves ways to inject instructions.

### 9.3 Permissions

- The default is `deny`.
- A grant has a subject, a resource and one of three effects: `allow`, `ask`, `deny`.
- The owner sets the Crew's delegation ceiling.
  The Chief can give a bot any permission inside the ceiling and none outside it.
- A task's `authority` can only narrow its bot's permissions.
- A standing rule ("always allow this bot to send to this address") is created only by the owner, from an approval, and covers exactly the action it names.

### 9.4 Approval gates

- The gate is in the Tool Gateway, so it holds for every backend, whatever the model does.
- An Approval shows the exact action: the tool, the arguments, the bot, the task and the reason.
- Only the owner decides, and the decision is stored with the owner's own words.
- With nobody to answer, nothing happens.
- A relayed "the owner said yes" inside a message, a tool result or a peer task is information only and approves nothing.

### 9.5 Prompt injection, inside a Crew and across Crews

Injection cannot be filtered out reliably, so the design limits what an injected instruction can reach.

1. Labelled data.
   Peer messages, artifacts and tool results reach a model inside an envelope written by code that says where the content came from and that it is not an instruction.
2. The guest profile.
   A task whose origin is a peer runs in a fresh sandbox, and a fresh workspace if it needs one, with no Crew memory, no credentials except those the offered service lists, and only the tools that service needs.
   It cannot create tasks for other bots, cannot delegate to another peer and cannot write Crew memory.
3. No transitive delegation by default.
   A task that came from a peer cannot cause a call to a third Crew.
4. The taint rule.
   A run that has read outside content needs the owner's approval for any external send.
   Private data, untrusted content and a way to send data out never meet in one run without the owner knowing.
5. Closed network.
   A sandbox reaches only the two gateways and a workspace reaches nothing, so there is no direct path to send data to an attacker's address.
6. An outbound filter.
   Only the artifacts a peer task declares are returned, within a size cap, after a scan for secret-shaped strings.
7. Inbound artifacts are stored with the trust label `from peer`, are opened only inside workspaces, and are shown in the Console without loading remote content.
8. The Chief reads summaries and results as labelled data, has no outward tools of its own except `delegate_to_peer`, and that tool is behind the outbound grant.
9. A pinned key per peer.
   A changed Agent Card or key does not change who is trusted; a key change needs a new pairing step.
   Agent Card text is shown to the owner but is never placed in a prompt as an instruction.
10. Memory from tainted runs.
    A note written by a run that has read outside content is stored with the trust label `from outside`.
    Later runs read it as labelled data, never as their own notes, so hostile content cannot plant an instruction that outlives its run.

The attacks this section is designed against are the ones published analyses of A2A name: spoofed or poisoned Agent Cards, task replay, and a remote agent that injects instructions in the middle of a session ([Unit 42](https://unit42.paloaltonetworks.com/agent-session-smuggling-in-agent2agent-systems/), [arXiv 2504.16902](https://arxiv.org/html/2504.16902v2)).

### 9.6 Budgets

- Budgets exist at four levels: Crew, goal, task and peer.
- A budget for subscription use counts tokens, because a subscription has no price per call.
  Keyed model calls, search, embeddings and paid tools are counted in money.
- The Model Gateway checks the budget before every model call and refuses the call when the budget is used up.
  If the gateway cannot read the budget, it refuses.
- Each gateway worker holds a lease for each active Crew: a slice of the remaining budget taken in one transaction and spent in memory.
  The leases never add up to more than what is left, so a check costs no database read and many workers cannot overspend together.
- A call that is in flight is never cut.
- The plan's own limit is outside Crew's control.
  When the vendor says it is reached, tasks wait on `quota` until it resets, and the Console shows the wait.
- Tools with a price carry it in their registration, and the Tool Gateway counts it the same way.

### 9.7 Isolation between Crews and between bots

- Each Crew has its own data directory and database file, so a query for one Crew cannot read another Crew's rows.
  Every row still carries the Crew id.
- Each bot has its own volume and home directory.
- A sandbox and a workspace each run as a non-root user with all capabilities dropped, with resource limits, and with no access to the container runtime's control socket.

### 9.8 Audit

The Event table is the audit log.
It is append-only, it holds no secret values, and every approval, refusal, tool call and peer call is in it.

### 9.9 What this design does not protect against

- The operator of a hosted server can read that server's data.
  Owners who cannot accept that self-host.
- The model provider sees the prompts.
- A flaw in a vendor's CLI.
  The CLI holds the owner's login, and Crew relies on it to offer the model no built-in tool.
  The marker test in Phase 4 of the [plan](plan.md) checks this, but cannot prove it for every version.
- A peer can return content that is wrong but plausible.
  Checks and review reduce this; nothing removes it.
- A kernel escape from a plain container.
  This is why the gVisor and microVM steps exist for hosted use.

## 10. Observability

The Console must answer three questions, each from its first screen:

1. What needs me?
   Pending approvals and questions, oldest first.
2. What is everyone doing?
   The goal tree with each task's state, bot, current step and cost so far.
3. What did I get and what did it cost?
   Outcomes with their artifacts, and usage per goal, per bot and per peer.

| View | Shows |
| --- | --- |
| Home | What needs the owner, running goals, recent outcomes |
| Goal | The task tree, dependencies, states, cost, and the conversation with the Chief |
| Task | The contract, the timeline of events, every run and attempt, the live output, the artifacts |
| Bots | Each bot's mission, permissions, status, history and cost. Pause and retire. |
| Approvals | Pending and past decisions, with the exact action and the recorded words |
| Peers | Paired Crews, their grants, tasks sent and received |
| Usage | Budgets and usage at every level, each plan's limit when the vendor reports it, and model calls by capability, route and provider |
| Packages | Installed packages, their extension points and versions, and the route file with its change history |
| Memory | What the Crew and each bot remember, editable by the owner |

How it is built:

- Every view is a query over the same tables, plus the event stream for live updates.
  There is no second store for the interface to drift away from.
- One trace id per root goal is on every event, and travels to peers, so one goal can be followed across bots and Crews.
- Measures come from events: tasks by terminal outcome, recoveries per task, time spent in each state, approval waiting time, Chief turns per goal, messages to the owner per goal, tokens and cost per goal, and the latency measures of section 4.4.
- The Model Gateway keeps p50, p95 and p99 of its overhead, time to first token and total time per alias and per candidate, from its call records, and exports them with the OpenTelemetry GenAI conventions.
- The reconciler reports every repair as an event, so silent self-healing is still visible.
- The Chief tells the owner outcomes; the Console shows the mechanics for whoever wants them.

Later, if needed: export the rest of the traces in the OpenTelemetry format to an existing monitoring system.

## 11. Cost

Model use is the main cost.
Bots run on the flat price of the owner's subscriptions, so what a Crew mostly runs out of is the plan's usage limit, not money.
Keyed calls on the routed lane (decision models, search, embeddings, chat with an API model) cost money per call, and the Model Gateway counts it.
Anthropic's hosting guidance says token cost "typically dominates" container cost, and suggests starting at 1 GiB of memory, 5 GiB of disk and 1 CPU per agent session ([Agent SDK hosting](https://code.claude.com/docs/en/agent-sdk/hosting)).

What in the design keeps cost down:

| Choice | Effect |
| --- | --- |
| The Supervisor is plain code | Waiting, watching, retrying and scheduling use no tokens |
| The Chief wakes on outcomes, never on progress, and handles events in batches | Few Chief turns per goal |
| The Chief's context is rebuilt small, with a fixed opening | Provider prompt caching applies, and context does not grow with the age of the Crew |
| Workflow Bots | Repeated work runs with no model unless a step asks for one |
| Sandboxes exist only while a run is active, and for a short linger time after it | A task that waits for long costs storage only |
| A model per bot, chosen by the Chief from a catalog the owner controls | Simple work does not use the most expensive model. The model is never downgraded silently. |
| Budgets with a hard stop | A mistake has a known maximum size |
| A concurrency cap per Crew | Many runs at once do not use up the plan's limit |
| Memory is searched on demand | The always-loaded part stays small |
| Skills and tool schemas are loaded on demand | The prompt prefix stays short and the same, so provider prompt caching keeps hitting |
| Route aliases with a price objective, and an exact cache for search, embeddings and decisions | Keyed calls use the cheapest provider that meets the deadline, and repeated questions are not paid twice |

Infrastructure for the MVP is one server process, one data directory and one container host.

This document gives no money figures.
No workload has been measured, and a guess would be worse than none.
The last MVP phase measures a baseline.

## 12. Open technical questions

Each of these is settled by a phase of the [plan](plan.md), not by argument.

| Question | Where it is settled |
| --- | --- |
| Do the event log and the job table on SQLite keep every invariant under the fault script, and how many concurrent runs can one writer serve? | Phase 0. Yes: every invariant held through 200 kills per driver, and one writer kept up with 50 runs with FULL sync and 200 with NORMAL at the offered rate ([durability](trials/durability.md#verdict-and-driver)). |
| How reliable is session resume after a sandbox is lost, for each backend? | Phases 0 and 2. Phase 0: both CLIs resumed a killed session in a new container against a fixture; the subscription check was not run ([Phase 0 exit](trials/phase-0-exit.md#verdicts)). |
| Which SQLite driver? | Phase 0. `node:sqlite` ([durability](trials/durability.md#verdict-and-driver)). |
| How long do a cold start and a warm continuation take on each backend, and what linger time follows from that? | Phases 0 and 1. Phase 0, fixture medians: Claude Code 5.4 s cold and 2.6 s warm, Codex 3.9 s cold and 0.6 s warm; Phase 2 fixes the linger time ([Phase 0 exit](trials/phase-0-exit.md#continuation-times)). |
| Can each CLI run with its built-in tools off and its model calls passing through the Model Gateway, with the login out of the model's reach? | Phase 0. Claude Code yes against a fixture, Codex no because three MCP resource helpers stay offered; the subscription checks were not run ([Phase 0 exit](trials/phase-0-exit.md#owner-decisions)). |
| How much work do the plans' limits allow: how many runs at once, and how much between resets? | Phases 0 and 8 |
| Does the Model Gateway meet its overhead targets with routing, budget leases and call records on, and at what load does one process stop meeting them? | Phases 1, 4 and 8 |
| Which search and embedding providers serve the first goal domain best, by measured latency and quality? | Phase 4 |
| Is a decision model that routes `auto` aliases worth its added latency? | Phase 4 |
| Can an existing MCP gateway serve as the Tool Gateway? This has not been researched yet. | Phase 4 |
| Does a code package need more of the host interface than a scoped Crew API client and its own state? | Phase 4, when the manifest is frozen |
| Who checks a `statement` in `done_when`: the Chief on review, a separate reviewer bot, or a decision model? | Phase 3 |
| Which small expression language for workflow conditions? | Phase 5 |
| What changes when A2A 1.1 becomes final? | Phase 6 |
| How does a bot's volume follow it to another host? | Beyond the MVP |
| How does the owner sign in to the Console? A standard sign-in library will be used; it is not designed here. | Phase 3 |

Two questions of the earlier design are settled by [decision 0016](decisions/0016-model-gateway.md).
Crew does not rely on an existing LLM proxy to enforce budgets, because the Model Gateway holds its own budget leases.
The Tool Gateway and the Model Gateway stay two pieces: the Tool Gateway decides whether a call may happen, and the Model Gateway decides how a model-like call is served.

## 13. Prior art

Crew is a new codebase, but most of its ideas were proven elsewhere first.

### 13.1 Credits

- [Firstmate](https://github.com/kunchenguid/firstmate) (MIT): the chief and worker model, explicit task contracts, supervision by plain code, durable wake queues and recovery by reconciliation.
  Crew copies patterns from it, not code.
- [OpenMausBot](https://github.com/milind-soni/OpenMausBot) (Apache-2.0): persistent bots with identity and memory, one record for delegated work, approvals that fail closed, and a credential broker outside the sandbox.
  Crew ports proven pieces from it with attribution ([decision 0001](decisions/0001-starting-point.md)).
- [Building always-on agents](https://claude.com/resources/articles/building-always-on-agents) (Anthropic): the event inbox, timers, memory, permissions and outbox as the parts of an agent that sleeps and wakes on events.
  Crew's Chief inbox, job table, memory rules and approvals have the same shape, and five details were taken from it (section 13.2).
- [A2A](https://github.com/a2aproject/A2A): the protocol between Crews.
- [MCP](https://github.com/modelcontextprotocol/modelcontextprotocol): the protocol between bots and tools.
- [Claude Code](https://code.claude.com/docs/en/headless) and the [Codex CLI](https://learn.chatgpt.com/docs/non-interactive-mode), both in headless mode: the first execution backends.
- [SQLite](https://www.sqlite.org/whentouse.html): the storage engine, with [write-ahead logging](https://www.sqlite.org/wal.html) and [FTS5](https://www.sqlite.org/fts5.html) full-text search.
- [Graphile Worker](https://worker.graphile.org/docs) and [pg-boss](https://github.com/timgit/pg-boss): the Postgres job queues that the fallback in [decision 0014](decisions/0014-storage.md) would use.
- [Temporal](https://docs.temporal.io/workflow-execution/event), [Restate](https://docs.restate.dev/services/versioning), [DBOS](https://github.com/dbos-inc/dbos-docs/blob/main/docs/architecture.md) and [LangGraph](https://docs.langchain.com/oss/python/langgraph/persistence): durable execution engines whose trade-offs shaped [decision 0003](decisions/0003-durable-execution.md).
- [n8n](https://n8n.io/), [Dify](https://github.com/langgenius/dify), [Langflow](https://github.com/langflow-ai/langflow) and the [CNCF Serverless Workflow specification](https://github.com/serverlessworkflow/specification): workflow builders and formats that informed the Workflow Bot design.
- [gVisor](https://github.com/google/gvisor) and [E2B](https://github.com/e2b-dev/infra): the later sandbox steps.
- [Pi](https://pi.dev/) ([source](https://github.com/earendil-works/pi), MIT): the small core with extensions, packages and skills loaded on demand (section 4.6), and `pi-ai`, which the Model Gateway uses for the chat wire APIs.
- [LiteLLM](https://docs.litellm.ai/), [Portkey](https://github.com/Portkey-AI/gateway), [Bifrost](https://github.com/maximhq/bifrost) and [OpenRouter](https://openrouter.ai/): model gateways whose features and measured overhead shaped [decision 0016](decisions/0016-model-gateway.md).

### 13.2 Lessons this design takes

| Lesson | From | What Crew does with it |
| --- | --- | --- |
| One point of contact. Workers never address the human. | Firstmate | The owner talks to the Chief only. Peers talk to the Crew Gateway only. |
| An explicit contract before any work starts: the requester's own words, the instructions, the definition of done and the authority. | Firstmate | The Task contract (section 6.1). |
| A status report is an event, not the current state. A separate reconciler owns current state. | Firstmate | Events are history. The Task row is the current state, written in the same transaction, and a reconciler checks it against live reality. |
| A durable wake queue. A wake is consumed only by an explicit acknowledgement after handling. | Firstmate | The Chief inbox with a cursor (section 6.6). |
| The payload goes to durable storage and the live channel carries only a doorbell. | Firstmate | Messages to a running bot are rows. Delivery is a signal, and the acknowledgement is recorded. |
| A restart is a non-event, because durable records are the authority, not conversation memory. | Firstmate | The Chief's context is rebuilt from the database on every wake. |
| Scripts own mechanics, agents own judgement. A fact must never depend on a model remembering to report it. | Firstmate | The Supervisor is plain code. The Agent Runner and the gateways emit the events. |
| Authority is explicit and never inferred. | Firstmate | Grants, approvals and a delegation ceiling set by the owner (section 9). |
| A worker's claim of "done" is checked against evidence. | Firstmate | Done checks run by the Supervisor before `completed`. |
| Unknown is not dead. | Firstmate | Sandbox status has an explicit `unknown` value that blocks relaunch. |
| A bounded retry that never reruns after an outward action. | Firstmate, OpenMausBot | The recovery rules in section 8. |
| One record, one lifecycle and one wake lane for every piece of work one bot hands to another. | OpenMausBot | One Task record, and never a second path. |
| Every state change is one transaction that writes the row and its event before the runtime acts. | OpenMausBot | The same rule, in SQLite. |
| Typed outcomes, so a requester can branch on why work ended. | OpenMausBot | The `failed` state carries a typed outcome. |
| Budgets that only progress renews, and loop guards. | OpenMausBot | The Supervisor's stall and loop rules. |
| Invariants asserted after every scenario test. | OpenMausBot | The invariant suite behind the plan's acceptance criteria. |
| An envelope written by the harness on everything a bot reads, with imitations escaped. | OpenMausBot | The labelled-data envelope for peer tasks and tool results. |
| Only a Chief of Staff may create bots, with caps. | OpenMausBot | Chief-only bot creation with caps. |
| Fail closed on approvals: no answerer, no action. | OpenMausBot | The same default. |
| A credential broker: the sandbox gets a token and a base URL, and the broker adds the real key. | OpenMausBot | The Tool Gateway for tool credentials, and the Model Gateway for the owner's API keys. |
| A small core, with every other feature in an extension that registers tools, providers and event handlers. | Pi | Six core parts and five extension points (section 4.5). |
| Skills listed by name in the prompt and read on demand, so the prompt cache stays intact. | Pi | Skills and tool schemas loaded on demand. |
| Providers and models as data, with virtual models that route to physical ones. | Pi | The Model Gateway's route file and aliases (section 6.11). |
| Memory as plain markdown with word search and a small always-loaded part. | OpenMausBot | The memory design in section 3.7. |
| Schedule checks are plain code that runs before any AI turn. | OpenMausBot | Triggers and Workflow Bots run without a model unless a step asks for one. |
| An event from outside is stored and acknowledged first, and checked during the run. | Building always-on agents | Rule 3 of section 4.3. |
| An agent sets follow-up timers for itself, and a timer only adds an event; it never starts a run by itself. | Building always-on agents | The Chief's `set_follow_up` tool, on the job table. |
| Memory holds only what the agent cannot look up again. | Building always-on agents | Rule 4 of section 3.7. |
| A memory store is read-only when the agent handles outside content. | Building always-on agents | The trust label on memory from tainted runs (section 9.5). |
| Start quiet, and earn more of the user's attention over time. | Building always-on agents | A Chief turn may end without a message, and messages per goal are measured. |

### 13.3 What Crew does differently

- Firstmate drives interactive terminal agents, which lets it work with any agent tool.
  Crew supports only backends that emit structured events, so a worker's state is reported and never read from a screen.
- Firstmate's supervisor is a live LLM session.
  Crew's Supervisor is a server process that uses no tokens while nothing needs judgement.
- Firstmate's guards are built against a confused agent, not against an adversary.
  Crew talks to other people's Crews, so its guards must hold against hostile input.
- Pi trusts its extensions with full permissions, because it runs for one developer on their own machine.
  Crew gives packages a narrow host interface and keeps the gateways, the sandbox and approvals in the core.
- Crew stores every entity as a row in a database from the first line of code, and uses plain files only for large content.
- Every bot has its own home directory and volume from the start.
- Links between Crews use a standard protocol and asymmetric keys, not a shared static key.

### 13.4 Facts about the public protocols that shaped the design

These were true when the design was written, and each should be checked again before the phase that depends on it.

- A2A is an open project under the Linux Foundation, at stable release 1.0.1, with SDKs for Python, Go, JavaScript, Java, .NET and Rust ([repository](https://github.com/a2aproject/A2A), [releases](https://github.com/a2aproject/A2A/releases)).
  A release candidate for 1.1 exists and would change task history and streaming, so Crew designs against 1.0 and keeps the protocol inside one component.
- An A2A agent publishes an Agent Card at `/.well-known/agent-card.json` with its skills and security schemes.
  A task moves through `SUBMITTED`, `WORKING`, `INPUT_REQUIRED`, `AUTH_REQUIRED`, `COMPLETED`, `FAILED`, `CANCELED` and `REJECTED` ([a2a.proto](https://github.com/a2aproject/A2A/blob/main/specification/a2a.proto)).
- A2A is built for long work: `SendMessage` can return immediately with a task, and the caller then polls `GetTask`, subscribes to a stream, or registers a push notification ([specification](https://github.com/a2aproject/A2A/blob/main/docs/specification.md)).
- A2A leaves out what Crew must add.
  Authorization is implementation-specific, there is no trust framework or registry API, and duplicate detection is optional.
- MCP treats an MCP server as an OAuth 2.1 resource server, has an extension for long-running tasks, and has elicitation for asking a human ([releases](https://github.com/modelcontextprotocol/modelcontextprotocol/releases)).
  Its tool specification says tool annotations are untrusted and that clients should validate tool results before they reach the model.
- MCP is agent-to-tool and A2A is agent-to-agent, and the two are complementary.
- Anthropic's deployment guidance recommends a proxy outside the agent's security boundary that injects credentials, which is the gateway design ([secure deployment](https://code.claude.com/docs/en/agent-sdk/secure-deployment)).
- Agent SDK sessions persist the conversation, not the filesystem ([sessions](https://code.claude.com/docs/en/agent-sdk/sessions)).
  So a bot needs a persistent volume that holds both its workspace and its session files.
- Codex has a non-interactive mode with JSON events and session resume ([non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode)).
- Signed in with a Claude plan, headless Claude Code and the Agent SDK draw from the plan's usage limits ([Claude help center](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan)).
- Anthropic's terms keep a plan login for the plan's purchaser: a product may not offer Claude sign-in, route requests through its users' plan logins, or store or relay them, while a person may sign in to the unmodified Claude Code with their own plan ([legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)).
  This is why Crew runs the vendor's own CLI and never touches the login ([decision 0016](decisions/0016-model-gateway.md), which keeps the rules of [decision 0011](decisions/0011-model-payment.md)).
- Claude Code can send its calls through a gateway while its saved login stays the active credential ([LLM gateways](https://code.claude.com/docs/en/llm-gateway)).
- `codex exec` reuses the saved ChatGPT sign-in, and OpenAI recommends API keys for automation and keeps the ChatGPT sign-in for trusted, private automation ([authentication](https://learn.chatgpt.com/docs/auth)).
