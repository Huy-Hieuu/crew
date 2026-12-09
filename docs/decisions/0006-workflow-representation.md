# 0006 - Workflow representation: a small declarative definition

Status: Superseded by [0015](0015-small-core-and-extensions.md)

## Context

A Workflow Bot is a structured, repeatable workflow with triggers, conditions and deterministic execution.
The Chief writes the definition, so it is produced by a model.
The owner must be able to read it, compare versions of it and approve it.
Each step must be a durable step.

## Options

| Option | For | Against |
| --- | --- | --- |
| A small declarative JSON definition, validated by a JSON Schema and run by our interpreter | It is data, so it can be validated, shown, compared between versions and approved. A model cannot smuggle arbitrary code into it. Each step is a durable step. | We write an interpreter, and the step vocabulary must be kept small on purpose. |
| Workflow as code: the Chief writes a function that runs in a sandbox | The most expressive. Models are good at code. | Arbitrary code needs a sandbox for every run, is hard to show and approve, and brings back the problem of code that changes while a run is in flight. |
| Embed n8n, Dify or Langflow | Many ready integrations and an editor. | By our reading, [n8n's licence FAQ](https://docs.n8n.io/n8n-community-license/community-license/license-faq) does not allow letting end users build workflows through your product, and [Dify's licence](https://github.com/langgenius/dify/blob/main/LICENSE) does not allow multi-tenant operation without written permission. Both readings must be confirmed with the vendors before anyone relies on them. Each is also a second system with its own credentials and execution model. |
| An open standard format ([CNCF Serverless Workflow](https://github.com/serverlessworkflow/specification) 1.x) | A documented vocabulary with SDKs for TypeScript and Python. | A large surface for an MVP, and we would still write the interpreter. |

Published evidence on whether models write a declarative format or code more reliably is mixed, and no controlled study was found.

## Decision

A Workflow Bot is a declarative definition with six step kinds: `tool`, `agent`, `branch`, `for_each`, `approval` and `wait`.
Integrations come from MCP: any tool behind the Tool Gateway is a workflow step.
Conditions use a small safe expression language and never arbitrary code.

## Consequences

- Crew writes and maintains an interpreter and a conformance suite.
- The design relies on schema validation and a repair loop, not on the model being right the first time.
- A run pins the definition version it started with, so editing a definition never changes a run in flight.
- A workflow with no `agent` step uses no model at all.
- A new step kind needs a real case that the six cannot express.
- Crew does not rebuild a library of integration nodes.

## Revisit when

- Owners edit workflows by hand often enough to need a visual editor.
- Real cases appear that the six step kinds cannot express.
  The next steps are a `code` step that runs in a sandbox, and import and export in the Serverless Workflow format.
