# P1-14 - End-to-end test in CI

Phase: 1.
Wave: 7.
Depends on: P1-10, P1-12, P1-13.
Can run in parallel with: nothing.
Needs: Docker.

## Goal

Write the Phase 1 end-to-end test: one task, created through the Crew API, runs on a real Claude Code CLI in a real sandbox through both gateways, and every Phase 1 acceptance criterion is checked by code.
It runs in CI on every pull request against the stand-in model, and on the owner's machine against the real vendor.
When it is green in CI on a fresh machine and the contract files are reviewed, Phase 1's exit gate is met.

## Read first

- [Plan, Phase 1](../../plan.md#phase-1---one-task-end-to-end): every acceptance criterion and the exit gate.
- [Design 4.3 Rules that hold everywhere](../../design.md#43-rules-that-hold-everywhere): the invariants checked after the scenario.
- [Design 4.4 Latency](../../design.md#44-latency) and `latency-targets.json`.
- `docs/trials/phase-0-exit.md`: the CI decision.
- `apps/server` (P1-12), `apps/console` (P1-13), `packages/testkit` (P1-10), and `checkConsistency` in `packages/task-service` (P1-03).

## Create

```text
tests/e2e/package.json             @crew/e2e; scripts: test:e2e
tests/e2e/src/stack.ts             starts the fixture site, the stand-in model (or not, in live mode) and the server in a temporary home
tests/e2e/src/probe.ts             the network probe run inside a sandbox
tests/e2e/src/one-task.e2e.test.ts the scenario and every assertion
tests/e2e/src/console.e2e.test.ts  the Console check with Playwright
tests/e2e/vitest.config.ts
.github/workflows/ci.yml           a second job, e2e
```

Add `tests/e2e` to the root `workspaces` list and the root script `"test:e2e": "npm run test:e2e -w tests/e2e"`.
The root `npm test` does not run the end-to-end tests.

## Interfaces and data shapes

Two modes, chosen by `CREW_E2E_MODEL`:

| Mode | Model | Where |
| --- | --- | --- |
| `stand-in` (default) | the `research-one-page` script of `@crew/testkit`, as the Model Gateway's upstream | CI and any machine |
| `live` | the vendor, with the owner's Claude Code login | the owner's machine only |

The scenario:

1. Start the stack in a temporary home with free ports.
2. `POST /crews/crew_local/tasks` with an `Idempotency-Key`, assigned to `bot_research`, asking for a one-page comparison from the fixture site's pages, with `done_when` naming the artifact `comparison.md`.
3. While it runs, open the Console task page in a headless browser and keep it open.
4. Wait for a terminal state, with a timeout.

## Assertions, one test each, named after the plan's criteria

1. **AC1:** the task is `completed`, it has the artifact `comparison.md` whose content is readable through `GET /artifacts/{artifact}/content`, and it has a result.
2. **AC2:** the open Console page showed each state change and each run event as it happened, without a reload; after a reload it shows the same rows in the same order.
3. **AC3:** `checkConsistency` reports no violation: no Task or Run state change without its Event, no gap in `seq`.
4. **AC4:** the run's usage, from its `run.usage` events, equals the sum of the Model Gateway's `model_calls` rows for the run, field by field.
   In stand-in mode, both also equal the stand-in model's own totals.
5. **AC5:** the probe, started through the Sandbox Provider with the same spec as a run but the probe as its command, reaches the Model Gateway and the sandbox listener and fails to reach `1.1.1.1:443`, `8.8.8.8:53`, the owner listener's port on the host, and `example.com`.
   Every model request recorded by the Model Gateway offered only the Tool Gateway's tools (`offered_tools`) and none of the CLI's built-in tools.
6. **AC6:** every tool call the model made has a `run.tool_called` and a `run.tool_returned` event; in stand-in mode there are exactly the script's two calls.
7. **AC7:** `handoff_ms` and every tool call's `overhead_ms` from `GET /tasks/{task}` are within `latency-targets.json`.
8. **Idempotency:** repeating the `POST` with the same key returns the same task and starts no second run.
9. **Failure path:** with the `fail-provider-error` script, a second task ends `failed` with the outcome `provider_error`, and the consistency check still reports no violation.
10. **Clean up:** after the scenario, no sandbox with this Crew's label is left running.

The CI job `e2e`:

- Runs on `ubuntu-latest` on every pull request, after `npm ci`.
- Installs Playwright's Chromium; the Claude Code CLI is inside the sandbox image.
- Builds the sandbox image, runs `npm run test:e2e` in stand-in mode, and uploads the server log and the Playwright trace when it fails.
- Uses no secret.

## Steps

1. Write the stack helper and the probe.
2. Write the scenario and the assertions, then the Console test.
3. Add the CI job.
4. Run it in stand-in mode locally and in CI.
5. Ask your supervisor for the owner to run it once in live mode on their machine, and paste that output into the pull request.
6. Run the CI job three times in a row on the pull request to show it is not flaky.

## Acceptance

1. `npm run test:e2e` passes in stand-in mode locally and in the `e2e` CI job, three runs in a row.
2. The live-mode run on the owner's machine passes, and its output is in the pull request.
3. Each assertion above fails when its rule is broken on purpose; show at least AC3 (append a task row change without its event), AC5 (start a sandbox on the default network) and AC7 (set a target of 1 ms) in the pull request, without committing the breaks.
4. `npm run check` passes.

## Out of scope

- Fault injection: killing the sandbox or the server mid-run (Phase 2).
- Anything beyond one task and one bot.

## Deliverable

One pull request titled `P1-14: End-to-end test in CI`.
After it merges, the Phase 1 exit gate still needs the owner's review of the contract files in `packages/contracts`.
