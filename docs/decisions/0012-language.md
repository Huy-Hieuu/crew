# 0012 - Language: TypeScript

Status: Proposed - default, awaiting owner confirmation

## Context

Crew has a server, an Agent Runner that runs inside sandboxes, and a web Console.
It drives Claude Code and the Codex CLI, and it depends on the A2A SDK and the MCP SDK.
All four have a TypeScript SDK.
The pieces to be ported from OpenMausBot are TypeScript.

## Options

| Option | For | Against |
| --- | --- | --- |
| TypeScript for everything | The Console needs TypeScript in any case. All four SDKs exist for it. One language covers the server, the Agent Runner and the Console, and types are shared between them. Ported code needs no translation. | A team that is stronger in Python works more slowly at first. |
| Python for the server, TypeScript for the Console | An equal choice for the SDKs. It suits a team that is stronger in Python. | Two languages and two sets of contract types. Ported code must be rewritten. |

## Decision

The whole system is written in TypeScript.

## Consequences

- The contract files (JSON Schema and OpenAPI) are the source of the shared types.
- The SQLite driver is chosen in Phase 0 of the [plan](../plan.md) ([decision 0014](0014-storage.md)).
- Contributors need TypeScript for every part of the system.

## Revisit when

- The project owner or the first contributors are much stronger in Python.
  This must be settled before Phase 1 of the [plan](../plan.md), because changing the language later means rewriting the server.
- A needed SDK stops being maintained for TypeScript.
