# 0001 - Starting point: a new codebase that ports proven pieces from OpenMausBot

Status: Accepted

## Context

[OpenMausBot](https://github.com/milind-soni/OpenMausBot) already contains a large part of what Crew needs inside one Crew.
It has Chief of Staff bots that can create other bots, a single delegation record with a restart policy, approvals, a sandbox, a credential broker, memory, schedules, usage caps and a user interface.
It has no standard Crew-to-Crew protocol and no deterministic multi-step Workflow Bots.
It is TypeScript on Node under Apache-2.0, with a separately licensed `enterprise/` directory and trademarked names.

The three things that make Crew different are properties of the core, not features to add later: a uniform task record on a server database, deterministic Workflow Bots, and a standard Crew network.

## Options

| Option | For | Against |
| --- | --- | --- |
| A new, small codebase | The core can be built around the uniform task record from the first line. Full control of the design and the name. | The engine drivers, the sandbox, the gateways and the interface must be built or ported. |
| Fork or extend OpenMausBot | Most of the single-Crew MVP points exist there in some form today. Apache-2.0 allows it. | Crew would inherit a desktop-first server and its storage layout. The name is trademarked, and hosted and team features sit in the separately licensed directory. A fork must either track a fast-moving upstream or freeze. |
| Contribute the missing parts to OpenMausBot | The least code. | Crew becomes a feature set of another product, not a product. |

## Decision

Crew is a new codebase, in this repository.
It ports proven pieces from OpenMausBot under Apache-2.0 with attribution, starting with the Claude and Codex drivers and the credential broker idea.
It copies patterns, not code, from [Firstmate](https://github.com/kunchenguid/firstmate).

## Consequences

- The engine drivers, the sandbox, the gateways and the Console are Crew's own work, so the early phases are larger than they would be on a fork.
- The data model and the durability design apply as written, with no retrofit.
- Every ported file keeps its original licence notice, and a `NOTICE` file lists what was ported and from where, added with the first ported code.
- Nothing is ported from OpenMausBot's separately licensed `enterprise/` directory, and its trademarked names are not used.
- Crew does not follow OpenMausBot's release pace.
  A fix made upstream must be ported by hand.

## Revisit when

- Ported code grows into most of the codebase, so that Crew is a fork in everything but name.
- A working demo is needed sooner than the plan's first three phases can deliver.
