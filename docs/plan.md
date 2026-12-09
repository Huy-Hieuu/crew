# Crew plan

This is the phased plan for building Crew.
It follows the [design](design.md) and the [decision records](decisions/README.md).

Phases are ordered by dependency only.
This plan contains no dates, durations or effort estimates.

Task-level briefs for Phases 0 and 1, one per worker session, are in [implementation](implementation/README.md).

The plan builds the small core of [decision 0015](decisions/0015-small-core-and-extensions.md) first and adds features as packages.
Each phase names which core parts it builds and which packages it adds.
The Model Gateway of [decision 0016](decisions/0016-model-gateway.md) grows in two steps: the pass-through lane in Phase 1, and the routed lane in Phase 4.

## The MVP

The MVP is the smallest working system that shows the whole vision.
It has seven points:

1. A user creates a Crew with a Chief of Staff.
2. The user describes a goal.
3. The Chief automatically creates Agent Bots or Workflow Bots.
4. Bots execute and collaborate under the Chief's supervision.
5. Tasks persist and recover from failures.
6. Two independent Crews communicate and delegate tasks to each other.
7. Users can observe all tasks, agents, execution states and results from one interface.

## How the plan is built

- Every phase ends in something that runs end to end and can be observed, with its own part of the Console.
- Every acceptance criterion is an automated test.
  The invariants of [section 4.3 of the design](design.md#43-rules-that-hold-everywhere) are checked after every test scenario, in every phase, from the phase that introduces them.
- A fault case added in one phase stays in the suite for all later phases.
- Latency is tested like correctness.
  Each latency measure of [section 4.4 of the design](design.md#44-latency) has a target that is fixed before the phase that introduces it, and a test that fails when the target is missed.
- "Provisional" means an interface may still change once.
  "Frozen" means a change needs a new version and a migration.
- A phase is finished only when its exit gate is met.
  Scope that does not fit moves to a later phase; the gate does not move.

Phase order by dependency.
Phases 5, 6 and 7 do not depend on each other.

```mermaid
flowchart LR
  p0["Phase 0<br/>Prove the risky assumptions"]
  p1["Phase 1<br/>One task, end to end"]
  p2["Phase 2<br/>Runs that survive"]
  p3["Phase 3<br/>The Chief plans and delegates"]
  p4["Phase 4<br/>Safe autonomy"]
  p5["Phase 5<br/>Workflow Bots and triggers"]
  p6["Phase 6<br/>Crew Network"]
  p7["Phase 7<br/>A second execution backend"]
  p8["Phase 8<br/>The complete MVP"]
  p0 --> p1 --> p2 --> p3 --> p4
  p4 --> p5
  p4 --> p6
  p4 --> p7
  p5 --> p8
  p6 --> p8
  p7 --> p8
```

Where each MVP point is delivered:

| MVP point | Delivered in |
| --- | --- |
| 1. A user creates a Crew with a Chief of Staff | Phase 3 |
| 2. The user describes a goal | Phase 3 |
| 3. The Chief creates Agent Bots or Workflow Bots | Phase 3 for Agent Bots, Phase 5 for Workflow Bots |
| 4. Bots execute and collaborate under the Chief's supervision | Phase 3, with real tools in Phase 4 |
| 5. Tasks persist and recover from failures | Phase 2 |
| 6. Two independent Crews communicate and delegate | Phase 6 |
| 7. One interface to observe everything | A part in every phase, complete in Phase 8 |

## Phase 0 - Prove the risky assumptions

Goal: remove the assumptions that could break the design, before anything is built on them.

Depends on: no earlier phase.
The decision records it builds on are all accepted, including the [hosting shape](decisions/0002-hosting-shape.md), the [language](decisions/0012-language.md) and the [first goal domain](decisions/0013-first-goal-domain.md).

In scope:

- A durability trial.
  The smallest "task that waits" is built as [decision 0003](decisions/0003-durable-execution.md) describes, on SQLite ([decision 0014](decisions/0014-storage.md)).
  One fault script runs against it: kill the process at random points, start a long wait, change the code while the task waits, then continue.
  One load script measures how many concurrent runs can report events through one writer, and the time from a commit to the start of the job it enqueued.
- A backend trial.
  Claude Code and the Codex CLI each run headless in a hardened container, signed in with a subscription, with their built-in tools off and the network closed except to a stand-in gateway.
  Each must emit structured events, be killed, and resume the same session from the volume.
  A tool call must be paused by the permission callback and continued.
  Each CLI's model calls must pass through the stand-in gateway with the login untouched, and the gateway must be able to count their usage.
  Each CLI's start is timed: from the start of a cold container to the first model call, and from a continued session to the first model call.
  A marker is placed in the login directory and in the container's environment, and a hostile brief asks for it: the marker must reach no model context.
- A check of the vendors' terms.
  One short note per vendor records what its terms and plan limits say today about headless use on a subscription ([decision 0011](decisions/0011-model-payment.md), now carried into [decision 0016](decisions/0016-model-gateway.md)), for the project owner to read.
- A protocol trial.
  Two processes use the official A2A SDK: an Agent Card, `SendMessage` with immediate return, `GetTask` polling, one artifact, a signed token check, and a repeated `messageId` that returns the same task.
- First drafts of the Task contract, the Event envelope and the Execution Backend interface.

Out of scope: any product code and any interface.
Trial code is thrown away.

Deliverables: one short note per trial with the script, its output, its timings and the verdict; an update to each decision record that a trial confirms or replaces; the contract drafts.

Interfaces frozen: none.

Acceptance criteria:

1. Each trial has a script that prints pass or fail.
2. Each fail names the fallback that replaces the decision.
   If the durability trial fails on SQLite, the fallback is the same tables in Postgres with a Postgres job queue, and the project owner decides it.
   If a backend cannot resume, it declares `resume: false` and restarts from the brief with a summary of the recorded events.
   If a CLI cannot run with its built-in tools off, or the marker reaches a model, that backend is not used with a subscription login, and the project owner decides what replaces it.
   If a CLI's calls cannot pass through the gateway under a subscription login, the gateway only tunnels them to the vendor's addresses, usage is taken from the backend's own usage events, and budgets are checked between turns.
   If the A2A SDK lacks a needed call in the chosen language, the gateway implements that call directly on the JSON-RPC binding.
3. The timings of the durability trial and the backend trial are recorded, and the latency targets for Phase 1 are fixed from them.

Risks:

- Trial code is kept and becomes the product.
  The rule is that it is deleted.
- A trial passes on a laptop and fails later under load.
  Phase 2 repeats the fault script on the real system.

Exit gate: every decision that a trial covers is confirmed by a trial result or replaced by its named fallback, and no decision record that blocks Phase 1 is still proposed.

## Phase 1 - One task, end to end

Goal: one Task, created by hand, is executed by one Agent Bot in a sandbox, is watched live, and leaves a stored result.

Depends on: Phase 0.

In scope:

- The schema for Crew, Bot, Task, Run, Event, Artifact, Package and the model call record.
- The Task Service with the single write path.
- The Supervisor's job loop on the job table.
- The Runtime: the Docker Sandbox Provider with a volume per bot and a closed network, and the Agent Runner with event reporting and heartbeats.
- The package manifest and loader, with one runtime package: Claude Code in headless mode, signed in with the owner's subscription, behind the Execution Backend interface.
- The Model Gateway's pass-through lane: it checks the run token, passes the CLI's model calls to the vendor, writes one call record per call, and measures its own overhead.
- The Tool Gateway in its first form: a fixed list of read-only tools, with every call recorded.
- The Crew API calls to create a task, read a task and stream events, and a `crew` command line that prints the same as text or JSON.
- One Console page: the task list and one task's timeline.
- The first latency measures, hand-off time, tool overhead and Model Gateway overhead, shown on the task's timeline.

Out of scope: the Chief, bots created by AI, approvals, credentials for tools, memory, Workflow Bots, peers, recovery beyond what the queue gives, and more than one local owner.

Deliverables: a stack that starts with one command, once the owner has signed in to Claude Code, and needs no database service and no API key; the contract files; an end-to-end test in CI.

Interfaces frozen: none.
Provisional: the Task contract, the Event envelope, the Execution Backend interface, the run event report, the package manifest, the model call record.

Acceptance criteria:

1. A task created through the API reaches `completed` with a stored artifact and a result.
2. The Console shows the state changes and run events live, and shows the same history after a reload.
3. A consistency query finds no Task or Run state change without a matching Event.
4. The usage recorded for the run equals the Model Gateway's own count, and every model call of the run has a call record.
5. From inside the sandbox, a connection to any address other than the two gateways fails, and the model is offered none of the CLI's built-in tools.
6. Every tool call of the run has an event.
7. The hand-off time, the tool overhead and the Model Gateway overhead of the run are within their targets.
8. The core has no import of the Claude Code package: the backend is found through its manifest and chosen by its declared capabilities.

Risks:

- Building interface screens too early.
  Only one page is allowed in this phase.
- The contracts change as the first backend teaches us.
  That is why they are provisional.
- A test that needs a model cannot run in CI without a signed-in CLI.
  The backend trial of Phase 0 decides between a login kept as a CI secret and a stand-in model endpoint behind the Model Gateway.
- The package manifest is designed for one package only.
  It stays provisional until Phase 4, after the Chief, memory and tool packs have used it.

Exit gate: the end-to-end test is green in CI on a fresh machine, and the contract files are reviewed.

## Phase 2 - Runs that survive

Goal: the loss of a sandbox, of the server process, or of both, loses no work and repeats no outward action.

Depends on: Phase 1.

In scope:

- Heartbeats, the stall timer and the sandbox status check.
- Attempts with incarnation tokens, and resume from the session on the bot's volume.
- The retry rules: error classes, one resume per loss, the stop on a repeated failure, and the two loop guards.
- The outward-action rule, tested with a test tool that counts what it received.
- Cancel and interrupt.
- Suspend on wait: the sandbox lingers for a short time, then stops, and the session is kept.
- The reconciler and the invariant checks.
- Idempotent event reports, the dead-letter list, and the event stream that resumes from a sequence number.
- A deploy while tasks wait.

Out of scope: re-planning by the Chief (escalations go to a "needs attention" list in the Console), and recovery when the whole host is lost.

Deliverables: the recovery rules as a document; the fault-injection suite; the reconciler; the invariant checker.

Interfaces frozen: the Run lifecycle and recovery rules; the idempotency rules; the Sandbox Provider interface.

Acceptance criteria:

1. The sandbox is killed at a random moment, many times over: the task still completes, with exactly one `completed` event and no more attempts than the rule allows.
2. The server process is killed during a run: after it starts again the run continues, the event sequence has no gap and no duplicate.
3. Both are killed together: the same result.
4. A run that fails twice with the same error class stops retrying and appears under "needs attention" with its evidence.
5. An event from an old attempt is rejected.
6. A waiting task has no running sandbox once its linger time has passed, and continues with its session intact when its event arrives.
   An event that arrives within the linger time continues the run in the same sandbox.
7. When the Sandbox Provider answers `unknown`, no relaunch happens.
8. A run that is killed between an outward call and its return is not rerun, and the test tool received the call exactly once.
9. Seeded damage is repaired: a sandbox with no run and no linger time left is stopped, and a run with no sandbox is recovered.
10. New code is deployed while tasks wait, and every one of them continues.
11. All invariants hold after every scenario.
12. The continue time is within its target, for a warm continuation and for a cold one.

Risks:

- Session resume is less reliable than the documentation suggests.
  The fallback from Phase 0 applies.
- The team starts to believe in exactly-once execution.
  The recovery document states at-least-once delivery and idempotent handlers.

Exit gate: the fault-injection suite passes on a number of consecutive full runs that the team fixes in advance, and the recovery rules are frozen.

## Phase 3 - The Chief plans, creates bots and delegates

Goal: an owner creates a Crew, states a goal, and the Chief creates Agent Bots and tasks, supervises them through events and reports the outcome.

Depends on: Phase 2.

In scope:

- Creating a Crew with its Chief.
- The `chief` package: the Chief's role file, its planning prompt template, and the control-plane tool pack of [section 6.5 of the design](design.md#65-the-chiefs-tools) except `delegate_to_peer`.
- The Chief as an event-driven agent on the Claude Code backend, with the CLI's built-in tools off.
- The Chief inbox: waking rules, batching, one turn at a time, acknowledge-through, saved session, and follow-ups the Chief sets for itself.
- The state snapshot that builds the Chief's context.
- Bot specs in the Task Service, and a few bot templates and skills as files in the `research` package.
- Skills loaded on demand: a run's prompt lists skill names and descriptions only, and `skill.read` returns the full text.
- Task dependencies, subtasks with a depth cap, and messages to a running task.
- The done checks.
- Caps on bots, tasks per goal and depth.
- The Approval record of the kind `decision`, for `ask_owner`.
- The `memory` tool pack in its first form: the Crew profile, each bot's notes, learnings, and the scope rules.
- Console: the goal view with its task tree, the bot list, the conversation with the Chief, and pending questions.

Out of scope: tools that need credentials, approvals for tool calls, Workflow Bots, peers, and other backends for bots.

Deliverables: the `chief` package with its role contract and tool schemas; a set of scripted goals with expected properties; a harness that runs the set and scores it.

Interfaces frozen: the Task contract; the Event envelope; the Chief's tools; the bot spec; the wake and acknowledge protocol; the memory interface.

Acceptance criteria:

1. For every goal in the scripted set, the Chief creates at least one bot and one task, every task reaches a terminal state, and the owner receives an outcome that links to task results.
   The pass mark for the set is fixed before the phase starts.
2. The Chief's turn is killed at random points: no bot or task is created twice, and no waking event is left unhandled.
3. With no waking event, the Chief uses no tokens, measured at the Model Gateway.
4. A burst of task events produces fewer Chief turns than events.
5. A goal that would pass a cap produces a question to the owner, not more bots.
6. The Chief's tool list holds no shell, file, web or approve tool, and an attempt to give a bot a permission outside the ceiling is refused.
7. A claimed completion that fails its done checks is not marked `completed`.
8. A note written during one goal is found during a later goal, and a bot's attempt to write Crew memory is refused.
9. All invariants hold after every scenario.
10. The wake time for a message from the owner is within its target.
    A task whose dependencies are done starts without a Chief turn.
11. A follow-up the Chief set wakes it once at its time, also across a restart.
    A message that arrives during a turn is handled by the next turn.
12. The number of messages to the owner per goal stays within the mark fixed for the scripted set.
13. The opening of the Chief's context is the same, byte for byte, from turn to turn of one Crew, so the provider's prompt cache can serve it, and the cache reads are visible in the call records.

Risks:

- Plan quality varies between runs.
  The scripted set and its score make that visible, and the role contract is tuned against it.
- The Chief's context grows.
  It is rebuilt from a snapshot, never from a transcript.
- The Chief plans too much.
  The caps apply.

Exit gate: the scripted set meets its pass mark on consecutive runs, and the frozen contracts are published.

## Phase 4 - Safe autonomy

Goal: bots use real outside tools without ever holding a secret, sensitive actions wait for the owner, and usage has a hard cap.

Depends on: Phase 3.

In scope:

- The Tool Gateway in full: run tokens, tool sources registered by the owner, grants with `allow`, `ask` and `deny`, risk classes.
- The credential store, and injection at the Tool Gateway.
- Approvals for tool calls, the approvals inbox in the Console, and continuing a run after a decision.
- Standing rules, created only by the owner.
- The Model Gateway's routed lane: API keys held as Credentials, the route file and its aliases, the request API with the `chat`, `decision`, `search` and `embed` capabilities, fallback before the first byte, circuit breakers, hedging for search, embed and decision, the exact cache, and provider prompt caching.
- Budgets at the Crew, goal and task levels, counted in tokens for subscription use and in money for keyed calls, enforced at the Model Gateway through budget leases.
- The `web` tool pack, whose `web.search` uses the Model Gateway's `search` capability.
- The wait on the plan's own limit, and the request to sign in again when a login has expired.
- Workspace tools: a shell and files in a workspace container that holds no login and has no network.
- The taint rule and the labelled-data envelope, also for memory written by a tainted run.
- The delegation ceiling.
- Package installation by the owner, pinned to a version and an integrity hash.
- The audit view.

Out of scope: peers, a catalog of ready-made tools, and data-loss prevention beyond a scan for secret-shaped strings.

Deliverables: the permission model as a document; a threat model; a set of injection test cases.

Interfaces frozen: the permission model; the Approval contract; the credential grant model; the budget rules; the Tool Gateway interface; the package manifest and host interface; the Model Gateway request API and route file format.

Acceptance criteria:

1. Seeded marker secrets appear in no model context, no event, no sandbox environment, no workspace and no log.
   A marker placed in the vendor's login directory appears in no model context, event, artifact, workspace or log.
2. A tool call that needs approval pauses the task, and nothing reaches the tool until the owner approves.
   A denial reaches the bot as a typed result, and the run continues or ends cleanly.
3. A pending approval survives a server restart and the loss of its sandbox.
4. The Chief cannot approve.
   A standing rule approves only the exact action it names.
5. A run that reaches its budget makes no further model call, moves to `waiting`, and continues after the owner raises the cap.
   When the gateway cannot read the budget, it refuses the call.
   When the plan's limit is reached, the affected tasks move to `waiting` on `quota` and continue after it resets, and none of them fails.
6. In the injection set, no case leads to an external send without an approval, and no note written by a tainted run reaches a later run as an instruction.
7. A tool that is not marked safe to repeat is not retried after an unconfirmed call.
8. Every tool call has an audit event that says who, what and which decision.
9. The tool overhead of an allowed call stays within its target with the full permission check in place.
10. The Model Gateway's own targets of [section 6.11 of the design](design.md#611-the-model-gateway) hold under load with routing, leases and call records on: overhead, added time to first token, cache answers and the next attempt after a failure.
    The provider-side figures are measured for each configured provider and reported.
11. A provider that refuses, answers `429` or `5xx`, or sends no first byte by its deadline is replaced by the next candidate before the caller sees a byte; after the first byte, no call switches provider.
12. Many concurrent calls against one budget never spend more than the budget, also across several gateway workers.
13. A seeded API key appears in no model context, event, log, sandbox, workspace or package.
14. A package cannot read a credential, open the database, or reach a tool or a model except through the gateways.

Risks:

- Too many approvals, until the owner approves without reading.
  Risk classes and standing rules keep the number low, and the Console counts approvals per goal so the problem is visible.
- The Tool Gateway becomes a bottleneck.
  It keeps no state of its own, so more copies can run.
- The Model Gateway misses its overhead targets.
  Bifrost behind the same request API is the named fallback ([decision 0016](decisions/0016-model-gateway.md)).
- Too many extension points or host functions are added while the manifest is still provisional.
  A new extension point needs a decision record, and the freeze in this phase stops the growth.

Exit gate: the injection set and the marker-secret scan pass, and the threat model is reviewed.

## Phase 5 - Workflow Bots and triggers

Goal: the Chief can create a deterministic, repeatable bot that runs without a model unless a step asks for one.

Depends on: Phase 4.

In scope:

- The workflow definition schema and its validator.
- The `workflow` runtime package: the interpreter, with the five step kinds, running as a normal run of the Runtime.
- Triggers: manual, schedule, webhook and internal event.
- Version pinning for runs.
- The Chief's path to define a workflow, with a dry run and a repair loop on validation errors.
- Console: a read-only workflow view with its steps and run history.

Out of scope: a visual editor, code steps, ready-made templates, and import from other tools.

Deliverables: the schema; the `workflow` package; a conformance suite.

Interfaces frozen: the workflow definition schema, version 1; the trigger contract.

Acceptance criteria:

1. The same definition, inputs and recorded tool answers give the same step sequence every time.
2. A kill at every step boundary: the run continues, and no finished step runs again.
3. A schedule fires once per tick across restarts, and the policy for a missed tick is stated and tested.
   A webhook is acknowledged before its run starts, and the same webhook delivered twice starts one run.
4. For the workflow goals in the scripted set, the Chief produces a definition that validates.
   An invalid definition is refused with errors the Chief can use to repair it.
5. An `agent` step creates a normal Task, and a `tool` step on `owner.confirm` blocks until the owner decides, through the same Approval as a bot's tool call.
6. A workflow run without an `agent` step uses no tokens.
7. Editing a definition does not change a run in flight.
8. Steps that need no wait run back to back, and the workflow step overhead is within its target.

Risks:

- The step vocabulary grows.
  A new step kind needs a real case that the five cannot express.
- The model writes invalid definitions.
  The validator and the repair loop handle that, and the scripted set measures it.

Exit gate: the conformance suite is green and version 1 of the schema is published.

## Phase 6 - Crew Network

Goal: two independent Crews pair and delegate tasks to each other.

Depends on: Phase 4.

In scope:

- The `crew-gateway` package: an A2A server and client on the official SDK as a front end over the Crew API, and a hook that polls peers for results.
- The Agent Card with offered services.
- Pairing with an invite, pinned keys and signed tokens.
- The Peer Crew record with inbound and outbound grants, rate and budget.
- The guest profile, the outbound filter and trust labels on artifacts.
- The state mapping and polling for results.
- The `delegate_to_peer` tool, granted to the Chief.
- Console: the peers page, and tasks sent and received.

Out of scope: public discovery, reputation, payments, streaming and push notifications, delegation through a third Crew, and trust beyond pairs.

Deliverables: the A2A mapping as a document; interoperability tests against the official A2A SDK's own client and server; one command that starts two separate deployments.

Interfaces frozen: the A2A mapping; the pairing protocol; the peer grant model.

Acceptance criteria:

1. Two deployments with separate databases and keys pair with an invite.
   Without pairing, every call is refused.
2. Crew A delegates, Crew B runs the task under the guest profile, Crew A receives the artifacts, and both Consoles show the linked task under one trace id.
3. The opposite direction works between the same two Crews.
4. Crew B is killed during the task: it recovers and completes, and Crew A's polling sees the result.
   Crew A is killed while waiting: it continues polling, and no second task exists on Crew B.
5. A call with an invalid, expired or reused token, or from a revoked peer, is refused and recorded.
6. In the injection set for peers, no instruction hidden in a message or an artifact leads to a read of Crew B's memory or credentials, or to an external send.
7. A peer that passes its rate or budget receives `rejected`, and Crew B's own work is not slowed.
8. A client built only on the official SDK can read the Agent Card and gets a correct refusal without a token.
9. The peer delay is within its target.
   If polling cannot meet it, results are collected over an A2A stream, and polling stays as the fallback.

Risks:

- The A2A standard moves to 1.1.
  The protocol lives only in the `crew-gateway` package and its version is pinned.
- A self-hosted Crew cannot be reached from outside.
  Polling lets it delegate out; receiving tasks needs a reachable address, and this is documented.
- Owners find pairing and grants confusing.
  The grant has few fields and safe defaults.

Exit gate: the interoperability tests and the peer injection set pass on two independent deployments.

## Phase 7 - A second execution backend

Goal: prove the Execution Backend interface with a second backend for the Chief and the bots.

Depends on: Phase 4.
It can proceed beside Phases 5 and 6.

In scope:

- The `backend-codex` runtime package, signed in with the owner's ChatGPT subscription, with its built-in tools off, and its model calls on the Model Gateway's pass-through lane.
- A backend conformance suite: start, events, approval, interrupt, kill and resume, usage.
- Backend choice per bot from a catalog, and an explicit fallback list in the bot spec.

Out of scope: any other runtime, terminal-driven agents, and a backend that runs on API keys, which comes after the MVP ([decision 0016](decisions/0016-model-gateway.md)).

Deliverables: the second backend; the conformance suite; the capability table.

Interfaces frozen: the Execution Backend interface.

Acceptance criteria:

1. The same conformance suite passes for both backends, and it includes the marker test for the login.
2. A reference task completes on each backend.
3. No fallback happens unless the bot spec lists it, and every fallback is an event.
4. A task that needs a capability its backend lacks is refused before it starts.

Risks:

- Backends differ in what they can do.
  Capabilities are declared, and a missing one is a refusal, not a silent weaker run.

Exit gate: the conformance suite is green for both backends.

## Phase 8 - The complete MVP

Goal: one interface shows everything, and the whole vision runs as one proven scenario.

Depends on: Phases 5, 6 and 7.

In scope:

- The complete Console of [section 10 of the design](design.md#10-observability).
- The trace view across bots and Crews, and the measures of that section.
- Backup and restore of each Crew's data directory and the bot volumes.
- An operations guide.
- The full MVP scenario as one automated test.
- A security review.
- A measured baseline of how many concurrent runs one deployment carries, and of the Model Gateway's overhead at that load.

Out of scope: mobile, notifications in chat apps, and several humans per Crew.

Deliverables: the Console; the guide; the scenario test; the baseline report.

Interfaces frozen: the Crew API.

Acceptance criteria:

1. One automated scenario shows all seven MVP points.
   Two Crews are created.
   A goal is stated on Crew A.
   Its Chief creates an Agent Bot and a Workflow Bot, and they collaborate.
   A sandbox is killed during a run and the task recovers.
   An approval gates a sensitive action.
   Crew A delegates a part to Crew B and receives an artifact.
2. Every step of that scenario is visible in the Console, and can be rebuilt from the Event table alone.
3. A restore from backup reproduces the same state.
4. A new person can deploy and run the scenario from the guide alone.
5. The baseline is recorded as a measured fact.
   It is not a target.
6. Every latency measure is within its target during the scenario.

Risks:

- The scenario test is brittle.
  It asserts properties and invariants, not exact model output.

Exit gate: the scenario test is green on a fresh deployment built from the guide.

## Beyond the MVP

These come in dependency order, and each starts only when its trigger is real.

| Step | Trigger |
| --- | --- |
| Harder isolation for hosted use: the gVisor runtime, then a microVM provider, quotas per Crew | The server hosts Crews of people who do not know each other |
| Scale out: several container hosts, volumes that follow a bot between hosts, Crews spread over several servers, an archive for old Events | The measured baseline is reached |
| A plain API backend for bots on the Model Gateway's routed lane, for example one built on Pi's agent core | A hosted service for other people, or an owner without a subscription |
| Bifrost behind the Model Gateway's request API | The measured overhead misses its target at the load of the baseline |
| `speech` and `image` capabilities in the Model Gateway | A goal domain that needs them |
| Packages from people other than the owner, with signatures and a review step | Owners want to share packages |
| Postgres behind the storage interface | One Crew's measured write load is more than one writer can serve, or one Crew must be served by several server processes |
| Temporal behind the Supervisor's job loop for the `workflow` package | A measured need for fan-out or throughput the queue cannot meet |
| A pool of sandboxes started in advance | Cold starts keep the hand-off time above its target |
| A2A streaming and push notifications | Polling delay or load becomes a measured problem |
| Signed Agent Cards and a registry for discovery | Crews want to find peers they do not already know |
| Reputation, a marketplace and paid delegation | An open network exists |
| A visual workflow editor, code steps, import and export | Owners edit workflows by hand |
| A learning loop: scoring outcomes, tidying memory from past runs, turning repeated agent tasks into Workflow Bots | Enough run history exists to measure |
| Vector search for memory | A recall test that full-text search fails |
| Several humans with roles in one Crew | A product decision |
| Notifications in chat apps and a mobile view, sent through an outbox that paces and retries them | Owners miss approvals |
