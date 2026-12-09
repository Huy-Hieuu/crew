# 0004 - Agent runtime: the vendors' own CLIs in headless mode

Status: Accepted

## Context

An Agent Bot needs something to run on.
The vision asks for several execution backends, including LLM APIs, Claude Code and the Codex CLI.
The Supervisor must know a run's state, its tool calls, its approval requests and its usage as facts, without a model in the loop.
Model use is paid through the owner's subscriptions ([decision 0011](0011-model-payment.md)), and a subscription login works only in the vendor's own CLI.

## Options

| Option | For | Against |
| --- | --- | --- |
| The vendors' own agent CLIs in headless mode, which emit structured events: [Claude Code](https://code.claude.com/docs/en/headless) and the [Codex CLI](https://learn.chatgpt.com/docs/non-interactive-mode) | Typed events for state, tool calls, approvals and usage. Resume by session id. A permission callback. No screen reading. They accept the owner's subscription login. | Each has its own event format, so an adapter is needed per backend. |
| A plain LLM API loop of our own | The simplest backend, with full control of every step. | It needs an API key, which decision 0011 keeps for decision models only. |
| Interactive terminal sessions driven through a terminal multiplexer | Works with any agent tool, including ones with no API. Uses subscription logins as they are. | The state of a worker must be guessed from a rendered screen, which takes a large amount of code to do reliably. |
| One agent framework for everything | One programming model. | It excludes Claude Code and Codex as backends, which the vision asks for. |

## Decision

Crew has one small Execution Backend interface with seven methods and one normalized event stream ([design, section 6.3](../design.md#63-the-execution-backend-interface)).
The first backends are Claude Code and the Codex CLI, both in headless mode and signed in with the owner's subscription.
A backend runs with its built-in tools switched off.
Its only tools are the ones the Tool Gateway offers to that run, so every tool call passes one gate and the model has no tool that reads the sandbox it runs in.
A backend that cannot emit structured events is not supported.
The Chief runs on the same backends as the bots, and its only tools are the control-plane tools.

## Consequences

- Each backend needs an adapter and must pass the same conformance suite.
- Capabilities are declared by each backend, and rules read capabilities, never backend names.
- A task that needs a capability its backend lacks is refused, not run in a weaker way.
- A fallback to another backend happens only when the bot spec lists it, and every fallback is an event.
- Agent tools that can only be used through a terminal cannot be Crew backends.
- The vendors' own shell and file tools are not used.
  A bot that needs a shell and files gets workspace tools behind the Tool Gateway ([decision 0005](0005-sandbox.md)).
- A plain LLM API backend is not built for the MVP.

## Revisit when

- A backend that owners need cannot emit structured events and has no headless mode.
- A backend cannot run with its built-in tools off, or workspace tools prove clearly worse than the vendor's own tools for the work owners ask for.
- A backend's resume proves unreliable in Phase 0 or Phase 2 of the [plan](../plan.md).
  It then declares `resume: false` and restarts from the brief with a summary of the recorded events.

## Phase 0 result

Claude Code is confirmed against a local model fixture by the [Claude Code trial](../trials/backend-claude-code.md); its subscription checks were not run and wait on the owner's sign-in.
The Codex CLI failed the built-in tools check in the [Codex trial](../trials/backend-codex.md), so its fallback waits on the owner's decision; see the [Phase 0 exit note](../trials/phase-0-exit.md#owner-decisions).
