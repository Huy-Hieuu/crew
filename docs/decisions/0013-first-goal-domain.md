# 0013 - First goal domain: research that ends in a document

Status: Proposed - default, awaiting owner confirmation

## Context

Crew is goal-first, so in principle an owner can state any goal.
In practice the scripted goals, the bot templates and the done checks of Phase 3 of the [plan](../plan.md) need one domain to start with.
The first domain decides which tools and credentials the early phases need, and what the first users can do with Crew.

## Options

| Option | For | Against |
| --- | --- | --- |
| Research and analysis that ends in a document | It needs the fewest credentials: search, fetch and writing an artifact. The result is easy for an owner to judge. Read-only tools are enough for the first phases. | The first execution backends are strongest at software work, not research. |
| Software work on a repository | It is what Claude Code and the Codex CLI are best at. Done checks can be commands that pass or fail. | It needs repository credentials and outward actions such as pushing code from the first phase. It overlaps with existing coding-agent orchestrators such as Firstmate. |

## Decision

The first scripted goals and bot templates are for research and analysis that ends in a document.

## Consequences

- Phase 1 can use a fixed list of read-only tools.
- The first done checks are "an artifact exists" plus statements such as "every claim has a source link".
- Software work is not excluded.
  It becomes practical after Phase 4, when workspace tools, tools with credentials and approvals for outward actions exist.

## Revisit when

- The project owner wants a different first domain.
  This must be settled before the scripted goals of Phase 3 are written.
- Early users ask mostly for another kind of goal.
