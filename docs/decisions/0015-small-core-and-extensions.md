# 0015 - A small core, and everything else an extension

Status: Proposed - default, awaiting owner confirmation

Supersedes: [0006](0006-workflow-representation.md).

## Context

The design before this record had sixteen components, and each new feature was planned as one more part of the server.
A Crew must keep working for years while models, vendors, tools and protocols change under it.
A system that grows by adding core components gets harder to change with every feature, and every new part widens what must stay correct after a crash.

[Pi](https://pi.dev/) is a coding agent that stays small on purpose, and its source shows how ([earendil-works/pi](https://github.com/earendil-works/pi)):

- The core is one agent loop and four tools (`read`, `bash`, `edit`, `write`), with a system prompt and tool definitions below 1000 tokens ([blog](https://mariozechner.at/posts/2025-11-30-pi-coding-agent/), `packages/coding-agent/src/core/system-prompt.ts`).
- The four modes (interactive, print and JSON, RPC, SDK) are thin front ends over one `AgentSession` ([`docs/how-pi-works.md`](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/how-pi-works.md), `src/modes/`).
- Everything else is an extension, a skill, a prompt template or a package: one `ExtensionAPI` with `registerTool`, `registerProvider`, `registerCommand` and event hooks such as `tool_call` and `before_provider_request` ([`docs/extensions.md`](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md)), and packages installed from npm or git with a conventional `extensions/ skills/ prompts/ themes/` layout ([`docs/packages.md`](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/packages.md)).
- Sub-agents, plan mode, to-do lists, permission pop-ups and background shells are left out of the core; the blog gives the reasons, and the project ships them as example extensions (`examples/extensions/`: `subagent`, `plan-mode`, `permission-gate`, `sandbox`).
- Skills are loaded on demand: the system prompt carries only each skill's name, description and path, so the prompt prefix stays the same and the provider's prompt cache keeps working ([`docs/skills.md`](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/skills.md)).
- One provider layer serves about forty providers, because providers share a small number of wire APIs (`KnownApi` in `packages/ai/src/types.ts`), and custom providers and models are plain JSON in `models.json` ([`docs/models.md`](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/models.md)).
- A session is one append-only file whose entries form a tree, and compaction appends a summary entry instead of rewriting history ([`docs/session-format.md`](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/session-format.md), [`docs/compaction.md`](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/compaction.md)).

Pi's own choices also show where Crew must differ.
Pi extensions run in the same process with full permissions, and Pi has no permission gate by default because a single developer runs it on their own machine or in a container.
Crew runs unattended, reads hostile content and talks to other people's Crews, so its safety boundaries cannot be optional extensions.

## Options

| Option | For | Against |
| --- | --- | --- |
| Keep the sixteen-component design | Already written and reviewed. | Every feature is core code. The Chief, workflows, memory and A2A each add their own write paths, special cases and failure modes to the server. |
| A small core with a few extension points, in the style of Pi | The core is the part that must never break, and it stays small enough to test exhaustively. Features are packages that can be replaced or removed. The same few interfaces carry every feature. | The extension points must be designed well, because they become the most stable contract. Some features that were simple direct calls become calls through an interface. |
| Run Pi itself as Crew's runtime, and build Crew as Pi extensions | Reuses a working harness and its provider layer. | Pi extensions run with full permissions in the same process, which conflicts with Crew's gateways and sandbox. A subscription login must stay inside the vendor's own CLI ([decision 0016](0016-model-gateway.md)). Pi is one agent; Crew is a durable task system with many agents. |

## Decision

Crew is a small core with five extension points.
What must hold after a crash, against hostile input and across a restart is core; everything else is a package.

The core has six parts:

1. The Crew API: the one interface, HTTP plus a resumable event stream.
   The Console, the `crew` command line, the TypeScript SDK and the Crew Gateway are front ends over it, the way Pi's four modes are front ends over one session.
2. The Task Service: the single write path and the store for Crews, bots, tasks, runs, events, approvals, permissions, credentials, artifacts and the job table, on SQLite and files ([decision 0014](0014-storage.md)).
   It absorbs the Bot Registry and the Artifact Store, which were stores with no logic of their own.
3. The Supervisor: plain code that runs the job loop (the Durable Runner), timers, retries, done checks, the reconciler and the wake protocol.
4. The Runtime: the Execution Backend interface, the Sandbox Provider and the Agent Runner.
   Every run goes through it, whether the bot is the Chief, an Agent Bot or a Workflow Bot.
5. The Tool Gateway: the only door to a tool, which decides allow, ask or deny, holds tool credentials and records every call.
6. The Model Gateway: the only door to a model, a decision model, a search provider or an embedding model, which holds API keys, routes, caches and enforces budgets ([decision 0016](0016-model-gateway.md)).

The five extension points:

| Point | What a package adds | Example packages |
| --- | --- | --- |
| `runtimes` | An Execution Backend | Claude Code, Codex CLI, the workflow interpreter |
| `tools` | A tool pack or an MCP server, always served behind the Tool Gateway | Chief control-plane tools, memory, workspace, web, peer delegation |
| `providers` | A Model Gateway adapter for one wire API, and route entries | Anthropic Messages, OpenAI-compatible, a search provider |
| `hooks` | A subscriber to committed events that acts only through Crew API commands | Crew Gateway polling, notifications |
| `files` | Roles, skills, prompt templates, bot templates and workflow definitions | The Chief role, research skills |

What leaves the core:

- The Chief of Staff becomes a package: a role file, a planning prompt template and the control-plane tool pack.
  The Supervisor still wakes it and the Tool Gateway still keeps every other bot from using its tools.
- Plan mode and to-do lists are not built.
  The plan is the task tree in the Task Service, which is already durable and visible.
- Memory becomes a tool pack over Task Service tables, and its four scope rules stay as [decision 0007](0007-memory.md) states them.
- The workflow interpreter becomes a runtime package, so a Workflow Bot run is a normal run of the Runtime with no second engine.
- The A2A server, pairing and peer grants become the Crew Gateway package: a front end for inbound calls, a tool for outbound delegation and a hook for polling ([decision 0008](0008-crew-to-crew-protocol.md) and [decision 0009](0009-identity-and-trust.md) are unchanged).
- The Memory Service, the Bot Registry, the Artifact Store, the Durable Runner and the workflow interpreter are no longer separate components.
- The Console is a front end and its approval inbox is a view; the approval record and the gate stay in the core.

Workflow Bots keep the rules of [decision 0006](0006-workflow-representation.md), which this record replaces, with one step kind less:

- A Workflow Bot is a small declarative JSON definition, validated by a schema, run by the workflow runtime package.
- It has five step kinds: `tool`, `agent`, `branch`, `for_each` and `wait`.
  The `approval` step is removed: a step that needs the owner is a `tool` step on the `owner.confirm` tool, whose grant is always `ask`, so there is one approval gate and not two.
- Conditions use a small safe expression language and never arbitrary code.
- A run pins the definition version it started with, and a workflow with no `agent` step uses no model.

Rules for packages, where Crew differs from Pi on purpose:

1. Installing or removing a package is an owner-only action, pinned to a version and an integrity hash, and recorded as an event.
2. A package with only files is the default form, and it runs no code.
3. Code in a package (a runtime, a provider or a hook) gets a narrow host interface: a Crew API client scoped to its grants and its own key-value state in the Task Service.
   It gets no database handle and no credential value.
4. A tool never bypasses the Tool Gateway, and a model call never bypasses the Model Gateway, whatever package it comes from.
5. The core never reads a package name to decide anything; it reads declared capabilities, as for backends today.

## Consequences

- The core has six parts instead of sixteen components, and every invariant in the design applies to the core alone.
- Five more Pi lessons are adopted inside the core:
  - The system prompt of every bot is a fixed role file plus a list of skill names; skills, tool details and memory are loaded on demand, so the prompt prefix stays stable and provider prompt caching applies.
  - Tools behind the Tool Gateway are offered with short descriptions first, and their full schemas are loaded when the bot needs them, because Pi measured that tool definitions can take 7 to 9 percent of the context window.
  - The Event table stays the one history, and a bot's context is rebuilt from it instead of from a growing transcript, as Pi's compaction appends instead of rewrites.
  - Front ends share one interface, so a feature added to the Crew API reaches the Console, the command line and the SDK at once.
  - Model providers are plain data in a route file, not code per vendor ([decision 0016](0016-model-gateway.md)).
- The package manifest and the host interface become contracts.
  The plan introduces the manifest in Phase 1 with the first runtime package and freezes it in Phase 4, before the workflow, network and second-backend packages are built against it.
- Phases 5, 6 and 7 build packages, not core components, so each one also proves an extension point.
- Workflow definitions lose the `approval` step kind, which no definition uses yet.
- A feature that needs a new core part needs a new decision record.

## Revisit when

- A feature cannot be built through the five extension points without a special case in the core.
- An extension point stays unused through the MVP; it is then removed.
- Packages from people other than the owner become a goal.
  In-process code would then need its own sandbox, as Pi's later Codemode runs tool code in an interpreter ([You said no MCP](https://earendil.com/posts/you-said-no-mcp/)).
