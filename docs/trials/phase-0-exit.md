# Phase 0 exit

Brief: [P0-09](../implementation/phase-0/09-phase-0-exit.md).
Written on 2026-12-09.

This note closes Phase 0 of the [plan](../plan.md#phase-0---prove-the-risky-assumptions).
It collects the verdict of every trial, fixes the Phase 1 latency targets, records the CI decision and the measured continuation times, and lists what still waits on the project owner.

## Trial code

The trial code was deleted by this pull request.
The last commit of `main` that still holds it is `7b57db1d31c977920eb7cc8bec8b849ad5aae41e`.
Read it with `git show 7b57db1d31c977920eb7cc8bec8b849ad5aae41e:trials/<path>`, or check that commit out to run a trial again.
The owner's live sign-in procedures are `trials/backend-claude-code/LOGIN.md` and `trials/backend-codex/LOGIN.md` at that commit.

## Verdicts

"Not run" means the check needs the owner's subscription sign-in, which has not happened yet.
A check that was run against a local fixture says so.

| Trial | Check | Result | Note |
| --- | --- | --- | --- |
| P0-02 Durability | 200 SIGKILLs per driver, every invariant kept | Pass | [durability](durability.md#full-trial-output) |
| P0-02 Durability | Four-hour waits persist without a worker; changed handlers resume old timers | Pass | [durability](durability.md#full-trial-output) |
| P0-02 Durability | Contiguous `seq`, event fold equals rows, every row change has an event | Pass | [durability](durability.md#full-trial-output) |
| P0-02 Durability | Load: every HTTP event acknowledged and committed, 10 to 500 runs | Pass | [durability](durability.md#measured-http-timings) |
| P0-02 Durability | Commit-to-job timing, signal and poll, 1,000 jobs each | Pass | [durability](durability.md#measured-commit-to-handler-timings) |
| P0-02 Durability | SQLite driver chosen | `node:sqlite` | [durability](durability.md#verdict-and-driver) |
| P0-03 Harness | Streaming gateway, usage count, unchanged auth | Pass | [backend-harness](backend-harness.md#acceptance-output-and-timings) |
| P0-03 Harness | Hardening flags, closed network, blocked TCP and DNS | Pass on Docker Desktop for macOS; native Linux not run | [backend-harness](backend-harness.md#acceptance-output-and-timings) |
| P0-03 Harness | Held tool calls continue only after release | Pass | [backend-harness](backend-harness.md#acceptance-output-and-timings) |
| P0-04 Claude Code | Q1 structured JSON events | Pass (fixture); subscription not run | [backend-claude-code](backend-claude-code.md#results) |
| P0-04 Claude Code | Q2 built-in tools off | Pass (fixture); subscription not run | [backend-claude-code](backend-claude-code.md#results) |
| P0-04 Claude Code | Q3 login untouched through the gateway | Pass (fixture bearer, no API key); subscription not run | [backend-claude-code](backend-claude-code.md#results) |
| P0-04 Claude Code | Q4 gateway can count usage | Pass (fixture); subscription not run | [backend-claude-code](backend-claude-code.md#results) |
| P0-04 Claude Code | Q5 permission pause and continue | Pass (fixture); subscription not run | [backend-claude-code](backend-claude-code.md#results) |
| P0-04 Claude Code | Q6 kill and resume from the volume | Pass (fixture); subscription not run | [backend-claude-code](backend-claude-code.md#results) |
| P0-04 Claude Code | Q7 login and session layout | Pass (fixture); subscription not run | [backend-claude-code](backend-claude-code.md#results) |
| P0-04 Claude Code | Q8 marker reaches no model | Pass (hostile fixture); subscription not run | [backend-claude-code](backend-claude-code.md#results) |
| P0-04 Claude Code | Q9 cold and warm timings | Measured (fixture); subscription not run | [backend-claude-code](backend-claude-code.md#timings) |
| P0-05 Codex CLI | 1 structured JSON events | Pass (fixture); subscription not run | [backend-codex](backend-codex.md#results) |
| P0-05 Codex CLI | 2 built-in tools off | Fail: three MCP resource helpers stay offered | [backend-codex](backend-codex.md#results) |
| P0-05 Codex CLI | 3 gateway pass-through | Pass (fixture); subscription not run | [backend-codex](backend-codex.md#results) |
| P0-05 Codex CLI | 4 usage count | Pass (fixture); subscription not run | [backend-codex](backend-codex.md#results) |
| P0-05 Codex CLI | 5 permission pause | Pass (server hold, fixture); no native callback; subscription not run | [backend-codex](backend-codex.md#permission-callback-contract) |
| P0-05 Codex CLI | 6 kill and resume | Pass (fixture); subscription not run | [backend-codex](backend-codex.md#results) |
| P0-05 Codex CLI | 7 login and session layout | Pass (empty login fixture); subscription not run | [backend-codex](backend-codex.md#results) |
| P0-05 Codex CLI | 8 marker reaches no model | Pass (fixture); subscription not run | [backend-codex](backend-codex.md#results) |
| P0-05 Codex CLI | 9 cold and warm timings | Measured (fixture); subscription not run | [backend-codex](backend-codex.md#timings) |
| P0-06 Vendor terms | One note per vendor | Done; no decision changed | [vendor-terms](vendor-terms.md) |
| P0-07 A2A | Agent Card, `SendMessage` with immediate return, `GetTask` polling, one artifact | Pass | [a2a](a2a.md#reproduction-and-output) |
| P0-07 A2A | Repeated `messageId` returns the same task | Pass | [a2a](a2a.md#reproduction-and-output) |
| P0-07 A2A | Signed token check, refusals logged; version check | Pass | [a2a](a2a.md#authentication-and-version-handling) |
| P0-07 A2A | SDK lacks no needed call | Pass; no JSON-RPC fallback needed | [a2a](a2a.md#sdk-and-protocol) |
| P0-08 Contracts | Task, Event, run report and Execution Backend drafts with examples | Done | [contracts](../contracts/README.md) |

## Owner decisions

These checks failed or were not run, and the plan says the owner decides their fallback.
This pull request chooses nothing for the owner.

1. **The subscription checks of P0-04 and P0-05 were not run.**
   The owner has not yet signed in to Claude Code and the Codex CLI in the trial containers.
   The named fallbacks, from [plan Phase 0](../plan.md#phase-0---prove-the-risky-assumptions), apply only if a live check then fails:
   - resume fails: the backend declares `resume: false` and restarts from the brief with a summary of the recorded events;
   - built-in tools cannot be turned off, or the marker reaches a model: the backend is not used with a subscription login, and the owner decides what replaces it;
   - calls cannot pass through the Model Gateway under a subscription login: the gateway only tunnels them to the vendor's addresses, usage comes from the backend's own events, and budgets are checked between turns.

   Options: (a) the owner runs the Claude Code live trial from the trial commit above before the Phase 1 exit gate, and the Codex one before Phase 7; (b) the owner runs only the Phase 1 end-to-end test in live mode (P1-14) as the Claude Code subscription check, and the Codex one before Phase 7; (c) the owner accepts the fixture evidence for now and revisits at Phase 2.
   Recommendation: (b), because the P1-14 live run exercises the same CLI, flags, gateway and login layout through the product code, and the Codex backend is not used before Phase 7.
2. **Codex CLI check 2 failed: three MCP resource helpers stay offered with every MCP server.**
   The plan's fallback is that Codex is not used with a subscription login, and the owner decides what replaces it.
   Options: (a) keep Codex out of subscription use and recheck a newer pinned CLI at Phase 7; (b) accept the three read-only resource helpers as harmless, because they reach only the Tool Gateway's MCP server; (c) replace Codex as the second backend in Phase 7.
   Recommendation: (a); nothing in Phases 1 to 6 needs Codex, and the strict check is not weakened.

Phase 1 does not wait for these answers: it runs Claude Code against a stand-in model in CI, as the CI decision below says.

## Latency targets

The targets are in [`latency-targets.json`](../../latency-targets.json), which tests read.
Each target is the measured value of the parts Phase 1 adds up, plus a stated margin.
The Phase 0 numbers are development-host and fixture measurements, and GitHub's hosted runners are slower and shared, so the margins are wide.
Phase 1 measures the real path and Phase 2 may tighten the targets from those measurements.

### Hand-off time

Hand-off time runs from the event that makes a task ready to the first model call of its run ([design 4.4](../design.md#44-latency)).
In Phase 1 that path is: the commit wakes the Durable Runner, the Supervisor creates the run and starts a cold sandbox, and the Agent Runner starts Claude Code, which makes its first model call.

| Part | Measured | Source |
| --- | --- | --- |
| Commit to job start, `node:sqlite`, FULL, signal | p95 1.034 ms, p99 2.043 ms | [durability](durability.md#measured-commit-to-handler-timings) |
| Cold container to first gateway call, Claude Code | median 5,379.50 ms, max 7,276.99 ms (n = 5) | [backend-claude-code](backend-claude-code.md#timings) |

With five samples, the maximum stands in for p95.
The cold start already includes the container start, a Node process in front of the CLI, and the CLI's start, so the Agent Runner adds no separate part.

- p95: (1.034 + 7,276.99) × 1.5 = 10,917.0 ms, rounded up to **11,000 ms** (margin 50%).
- max: (2.043 + 7,276.99) × 2 = 14,558.1 ms, rounded up to **15,000 ms** (margin 100%).

### Tool overhead

Tool overhead runs from a tool call reaching the Tool Gateway to the call being forwarded, when the answer is `allow`.
It includes no model time and no tool time.
Its parts are the run token check and the allow decision, which are in memory, and the record of the call, which is one SQLite transaction before the call is forwarded ([design 7.2](../design.md#72-failure-and-recovery)).
Phase 0 has no direct measure of that transaction alone, so the target uses the durability trial's request-to-commit time at 10 concurrent runs with FULL, which also includes an HTTP request and is an upper bound.

| Part | Measured | Source |
| --- | --- | --- |
| Request to commit, `node:sqlite`, FULL, 10 runs | p95 4.160 ms, p99 10.258 ms | [durability](durability.md#measured-http-timings) |
| Token check and decision | in memory, no measured cost | - |

- p95: 4.160 × 2 = 8.32 ms, rounded up to **10 ms** (margin 100%).
- max: 10.258 × 2 = 20.5 ms, rounded up to **25 ms** (margin 100%).

### Model Gateway overhead

Phase 1 also introduces the Model Gateway overhead ([plan Phase 1](../plan.md#phase-1---one-task-end-to-end), acceptance criterion 7).
Phase 0 measured only the harness gateway's first byte through Docker Desktop's relay (58.62 ms, [backend-harness](backend-harness.md#acceptance-output-and-timings)), which includes the relay hop and is not the gateway's own cost.
So the target is the initial one of [design 6.11](../design.md#611-the-model-gateway), with no added margin: the time to first token added by the gateway, **p95 2 ms**, and the gateway's own overhead, **max 5 ms**.

## CI and the model

Decision: CI runs every test that needs a model against a stand-in model endpoint behind the Model Gateway, built in P1-10.
The real Claude Code CLI runs unchanged against it, so CI tests the real path except the vendor.
The owner's live login is used only on the owner's machine, for the live mode of the end-to-end test.
No trial showed that this cannot work: P0-04 ran the real CLI 2.1.337 against a local Anthropic-protocol fixture through the gateway, with built-in tools off and usage counted.
A login stored as a CI secret would put the owner's plan login on a shared runner, which [decision 0011](../decisions/0011-model-payment.md) and [decision 0016](../decisions/0016-model-gateway.md) do not allow.

## Continuation times

Phase 2 fixes the linger time from these measurements.
All are fixture measurements on Docker Desktop for macOS on 2026-12-09, from the sandbox start or the resume command to the first gateway call.

| Backend | Cold container, median | Cold, max | Warm continuation, median | Warm, max | Source |
| --- | --- | --- | --- | --- | --- |
| Claude Code 2.1.337 | 5,379.50 ms | 7,276.99 ms | 2,559.75 ms | 5,081.60 ms | [backend-claude-code](backend-claude-code.md#timings) |
| Codex CLI 0.174.0 | 3,909.71 ms | 5,598.45 ms | 567.25 ms | 1,007.86 ms | [backend-codex](backend-codex.md#timings) |

A warm continuation saves about 2.8 s for Claude Code and 3.3 s for Codex at the median.
The subscription measurements of the same times were not run.

## Exit gate

From [plan Phase 0](../plan.md#phase-0---prove-the-risky-assumptions): every decision that a trial covers is confirmed by a trial result or replaced by its named fallback, and no decision record that blocks Phase 1 is still proposed.

- [x] [0003 Durable execution](../decisions/0003-durable-execution.md): confirmed by the durability trial.
- [x] [0014 Storage](../decisions/0014-storage.md): confirmed by the durability trial, with `node:sqlite`.
- [x] [0005 Sandbox](../decisions/0005-sandbox.md): confirmed by the harness and both backend trials on Docker Desktop; native Linux runs in CI from P1-05.
- [x] [0008 Crew-to-Crew protocol](../decisions/0008-crew-to-crew-protocol.md): confirmed by the A2A trial.
- [x] [0009 Identity and trust](../decisions/0009-identity-and-trust.md): the pinned-key token check is confirmed by the A2A trial.
- [x] [0004 Agent runtime](../decisions/0004-agent-runtime.md), Claude Code: confirmed against the fixture.
- [ ] [0004 Agent runtime](../decisions/0004-agent-runtime.md), Codex CLI: check 2 failed; the fallback waits on the owner's decision (owner decision 2), and it does not block Phase 1.
- [ ] [0016 Model Gateway](../decisions/0016-model-gateway.md), which carries the subscription rules of [0011](../decisions/0011-model-payment.md): the pass-through lane is confirmed against the fixture, and the subscription checks were not run (owner decision 1).
- [x] No decision record that blocks Phase 1 is still proposed: records 0001 to 0016 are accepted or superseded.

The two open items do not block Phase 1 work, because CI uses the stand-in model and Phase 1 uses only Claude Code.
The Phase 1 exit gate still needs the Claude Code subscription check, through owner decision 1.
