# Implementation briefs

This directory turns Phase 0 and Phase 1 of the [plan](../plan.md) into task briefs.
Each brief is written for one worker session that has never seen the design discussion.
One brief is one branch and one pull request, and each pull request can be tested and merged on its own.

The [design](../design.md) says what Crew is, the [plan](../plan.md) says the order of work, and the [decision records](../decisions/README.md) say why.
A brief never overrides them.
If a brief and the design disagree, stop and report the conflict instead of choosing.

## How a worker uses a brief

1. Read this file, then your brief, then every design and plan section your brief links under "Read first".
2. Check that every brief listed under "Depends on" is merged on `main`.
   If one is not, stop and report it.
3. Work on a branch from the latest `main`.
4. Build only what the brief lists under "Create" and "Steps".
   Anything under "Out of scope" waits for the brief that owns it.
5. Run the acceptance commands of the brief and `npm run check` from the repository root, and paste their output into the pull request description.
6. Open one pull request whose title starts with the brief id, for example `P1-03: Task Service`.

Stop and ask your supervisor, instead of guessing, when:

- a step needs the project owner, such as signing in to Claude Code or the Codex CLI, or choosing a fallback that a decision record names;
- an acceptance criterion cannot be met as written;
- the brief would require a change to the design, the plan or a decision record that the brief does not list.

## Ground rules for every task

### Stack

| Concern | Choice |
| --- | --- |
| Language | TypeScript for everything ([decision 0012](../decisions/0012-language.md)) |
| Runtime | Node.js 26, the current LTS line, pinned in `.node-version` |
| How TypeScript runs | Node's built-in type stripping: `node path/to/file.ts`, with no build step for server code, scripts or trials |
| Package manager | npm workspaces, one `package-lock.json` at the root |
| Lint | ESLint with typescript-eslint, one flat config at the root |
| Format | Prettier, checked in CI |
| Type check | `tsc --noEmit` over the whole workspace |
| Tests | Vitest |
| CI | GitHub Actions on every pull request |
| Storage | SQLite and plain files ([decision 0014](../decisions/0014-storage.md)); the driver is chosen by P0-02 |

These match the Crew Console under `apps/console` (npm, ESLint, TypeScript 6, Vitest), so the Console can join the workspace without a second convention.

### Code rules

- Each package is `packages/<name>` with the npm name `@crew/<name>`, `"type": "module"` and `"exports": { ".": "./src/index.ts" }`.
  Packages export TypeScript source; there is no build output to keep in sync.
- Each app is `apps/<name>` and is a program, not a library.
- Type stripping allows only erasable syntax: no `enum`, no `namespace`, no constructor parameter properties.
  Relative imports end in `.ts`.
- Tests sit next to the code as `*.test.ts`.
  A test that needs Docker is named `*.docker.test.ts`.
  It prints a skip line on a machine where Docker does not answer, and never skips in CI (`CI=true`), where Docker exists.
  A test that needs a signed-in vendor CLI is named `*.live.test.ts`, runs only when `CREW_LIVE=1` is set, and prints a skip line otherwise.
- Database columns and JSON on the wire use `snake_case`.
  TypeScript identifiers use `camelCase`, except for fields of contract types, which keep the wire names.
- No secret, login, token or personal detail is ever committed, logged or written into an event.
- Use the full component names from the design, such as Task Service and Tool Gateway, in code comments and documents.
- Markdown follows [CONTRIBUTING.md](../../CONTRIBUTING.md): one sentence per line and no em dash.

### Acceptance tests print pass or fail

- In product code, acceptance criteria are Vitest tests.
  Vitest prints a pass or fail line per test, and the brief names the test files.
- A Phase 0 trial script prints one line per check, `PASS <check>` or `FAIL <check>: <reason>`, then `RESULT: PASS` or `RESULT: FAIL`, and exits with 0 or 1.

### Trials are thrown away

Phase 0 code lives under `trials/<name>/`, each one an npm workspace named `@crew-trial/<name>`.
Trials may import each other, and nothing under `packages/` or `apps/` may import a trial.
Lint enforces this rule and a test checks it.
What a trial learns is kept in its note under `docs/trials/`, and P0-09 deletes `trials/` at the end of Phase 0.
Trial code never sets the structure of product code.

### Where things live

| Path | What | Created by |
| --- | --- | --- |
| `trials/` | Phase 0 trial code, deleted at the end of Phase 0 | P0-01 to P0-08 |
| `docs/trials/` | One note per trial, kept | P0-02 to P0-07 |
| `docs/contracts/` | Draft contracts from Phase 0 | P0-08 |
| `latency-targets.json` | The latency targets each phase tests | P0-09 |
| `packages/contracts` | JSON Schemas, OpenAPI, generated types, validators, the Execution Backend and Sandbox Provider interfaces | P1-01 |
| `packages/run-token` | Short-lived run tokens for the gateways | P1-01 |
| `packages/storage` | The storage interface on SQLite, migrations, artifact files, the job table | P1-02 |
| `packages/task-service` | The Task Service, the single write path | P1-03 |
| `packages/durable-runner` | The Durable Runner | P1-04 |
| `packages/sandbox-docker` | The Docker Sandbox Provider | P1-05 |
| `packages/model-gateway` | The Model Gateway | P1-06 |
| `packages/tool-gateway` | The Tool Gateway | P1-07 |
| `packages/backend-claude-code` | The Claude Code Execution Backend | P1-08 |
| `apps/agent-runner` | The Agent Runner and the sandbox image | P1-09 |
| `packages/testkit` | The stand-in model endpoint and the fixture web site for tests | P1-10 |
| `packages/supervisor` | The Supervisor, first form | P1-11 |
| `apps/server` | The Crew server: the Crew API and the one-command start | P1-12 |
| `apps/console` | The Crew Console; P1-13 adds the task page | [PR #2](https://github.com/Huy-Hieuu/crew/pull/2), P1-13 |
| `tests/e2e` | The Phase 1 end-to-end test | P1-14 |

## Task index

| Id | Brief | Depends on | Wave | Needs |
| --- | --- | --- | --- | --- |
| P0-01 | [Repository skeleton](phase-0/01-repo-skeleton.md) | - | 1 | - |
| P0-02 | [Durability trial](phase-0/02-durability-trial.md) | P0-01 | 2 | - |
| P0-03 | [Backend trial harness](phase-0/03-backend-trial-harness.md) | P0-01 | 2 | Docker |
| P0-04 | [Backend trial: Claude Code](phase-0/04-backend-trial-claude-code.md) | P0-03 | 3 | Docker, owner's Claude sign-in |
| P0-05 | [Backend trial: Codex CLI](phase-0/05-backend-trial-codex.md) | P0-03 | 3 | Docker, owner's ChatGPT sign-in |
| P0-06 | [Vendor terms notes](phase-0/06-vendor-terms.md) | - | 1 | Web access |
| P0-07 | [Protocol trial](phase-0/07-protocol-trial.md) | P0-01 | 2 | - |
| P0-08 | [Contract drafts](phase-0/08-contract-drafts.md) | P0-02, P0-04, P0-05 | 4 | - |
| P0-09 | [Phase 0 exit](phase-0/09-phase-0-exit.md) | P0-02 to P0-08 | 5 | Owner decisions if a trial fails |
| P1-01 | [Contracts and run tokens](phase-1/01-contracts.md) | P0-09 | 1 | - |
| P1-02 | [Storage](phase-1/02-storage.md) | P1-01 | 2 | - |
| P1-03 | [Task Service](phase-1/03-task-service.md) | P1-02 | 3 | - |
| P1-04 | [Durable Runner](phase-1/04-durable-runner.md) | P1-02 | 3 | - |
| P1-05 | [Docker Sandbox Provider](phase-1/05-sandbox-docker.md) | P1-01 | 2 | Docker |
| P1-06 | [Model Gateway](phase-1/06-model-gateway.md) | P1-01 | 2 | - |
| P1-07 | [Tool Gateway](phase-1/07-tool-gateway.md) | P1-01 | 2 | - |
| P1-08 | [Claude Code backend](phase-1/08-backend-claude-code.md) | P1-01 | 2 | Owner's Claude sign-in for the live test only |
| P1-09 | [Agent Runner and sandbox image](phase-1/09-agent-runner.md) | P1-08 | 3 | Docker |
| P1-10 | [Stand-in model and fixture site](phase-1/10-stand-in-model.md) | P0-09 | 1 | - |
| P1-11 | [Supervisor, first form](phase-1/11-supervisor.md) | P1-03, P1-04 | 4 | - |
| P1-12 | [Crew server and Crew API](phase-1/12-crew-server.md) | P1-05, P1-06, P1-07, P1-09, P1-10, P1-11 | 5 | Docker |
| P1-13 | [Console task page](phase-1/13-console-task-page.md) | P1-12, PR #2 merged | 6 | - |
| P1-14 | [End-to-end test in CI](phase-1/14-end-to-end.md) | P1-10, P1-12, P1-13 | 7 | Docker |

Tasks in the same wave of the same phase have no dependency on each other and can run in parallel.
P0-06 has no code dependency and can run at any time before P0-09.
No Phase 1 task starts before P0-09 is merged, because Phase 1 depends on the Phase 0 exit gate.

## Dependency order

```mermaid
%%{init: {"theme": "neutral"}}%%
flowchart TB
  subgraph phase0["Phase 0 - Prove the risky assumptions"]
    p001["P0-01 Repository skeleton"]
    p002["P0-02 Durability trial"]
    p003["P0-03 Backend trial harness"]
    p004["P0-04 Backend trial: Claude Code"]
    p005["P0-05 Backend trial: Codex CLI"]
    p006["P0-06 Vendor terms notes"]
    p007["P0-07 Protocol trial"]
    p008["P0-08 Contract drafts"]
    p009["P0-09 Phase 0 exit"]
  end
  subgraph phase1["Phase 1 - One task, end to end"]
    p101["P1-01 Contracts and run tokens"]
    p102["P1-02 Storage"]
    p103["P1-03 Task Service"]
    p104["P1-04 Durable Runner"]
    p105["P1-05 Docker Sandbox Provider"]
    p106["P1-06 Model Gateway"]
    p107["P1-07 Tool Gateway"]
    p108["P1-08 Claude Code backend"]
    p109["P1-09 Agent Runner and image"]
    p110["P1-10 Stand-in model and fixture site"]
    p111["P1-11 Supervisor, first form"]
    p112["P1-12 Crew server and Crew API"]
    p113["P1-13 Console task page"]
    p114["P1-14 End-to-end test in CI"]
  end
  p001 --> p002
  p001 --> p003
  p001 --> p007
  p003 --> p004
  p003 --> p005
  p002 --> p008
  p004 --> p008
  p005 --> p008
  p002 --> p009
  p004 --> p009
  p005 --> p009
  p006 --> p009
  p007 --> p009
  p008 --> p009
  p009 --> p101
  p009 --> p110
  p101 --> p102
  p101 --> p105
  p101 --> p106
  p101 --> p107
  p101 --> p108
  p102 --> p103
  p102 --> p104
  p108 --> p109
  p103 --> p111
  p104 --> p111
  p105 --> p112
  p106 --> p112
  p107 --> p112
  p109 --> p112
  p111 --> p112
  p112 --> p113
  p110 --> p112
  p112 --> p114
  p113 --> p114
```

Parallel waves:

| Phase | Wave | Tasks that can run at the same time |
| --- | --- | --- |
| 0 | 1 | P0-01, P0-06 |
| 0 | 2 | P0-02, P0-03, P0-07 |
| 0 | 3 | P0-04, P0-05 |
| 0 | 4 | P0-08 |
| 0 | 5 | P0-09 |
| 1 | 1 | P1-01, P1-10 |
| 1 | 2 | P1-02, P1-05, P1-06, P1-07, P1-08 |
| 1 | 3 | P1-03, P1-04, P1-09 |
| 1 | 4 | P1-11 |
| 1 | 5 | P1-12 |
| 1 | 6 | P1-13 |
| 1 | 7 | P1-14 |

## How Phase 1 fits together

The Phase 1 run of one task, with the brief that builds each piece:

```mermaid
%%{init: {"theme": "neutral"}}%%
sequenceDiagram
  autonumber
  actor Owner
  participant API as Crew API (P1-12)
  participant Tasks as Task Service (P1-03)
  participant Runner as Durable Runner (P1-04)
  participant Sup as Supervisor (P1-11)
  participant Sandboxes as Sandbox Provider (P1-05)
  participant Agent as Agent Runner (P1-09)
  participant Edge as Sandbox listener (P1-07, P1-12)
  participant Model as Model Gateway (P1-06)
  Owner->>API: POST /crews/{crew}/tasks
  API->>Tasks: createTask: event, row and job in one transaction
  Tasks-->>Runner: commit signal
  Runner->>Sup: job task.start
  Sup->>Tasks: create Run with an incarnation and run tokens
  Sup->>Sandboxes: start the sandbox on the bot's volume
  Sandboxes->>Agent: Claude Code backend (P1-08) runs the brief
  Agent->>Model: model calls, with the owner's login
  Agent->>Edge: web_fetch, artifact_write (Tool Gateway)
  Edge->>Tasks: run.tool_called and run.tool_returned events
  Agent->>Edge: POST /runs/{run}/events in batches
  Edge->>Tasks: accept the report
  Tasks-->>Runner: job run.finish
  Runner->>Sup: run.finish: task completed, sandbox stopped
  Owner->>API: GET /tasks/{task} and the event stream, shown by the Console (P1-13)
```

The sandbox reaches exactly two addresses: the Model Gateway listener, and the sandbox listener that serves the Tool Gateway and the run event reports.
The owner-facing Crew API listens on loopback only.
