# P0-09 - Phase 0 exit

Phase: 0.
Wave: 5.
Depends on: P0-02, P0-03, P0-04, P0-05, P0-06, P0-07, P0-08.
Can run in parallel with: nothing.
Needs: the project owner's decision for any trial that failed.

## Goal

Close Phase 0: record each trial's verdict in the decision records, fix the Phase 1 latency targets from the measured timings, settle the open questions that Phase 0 owns, and delete the trial code.
When this task is merged, Phase 1 can start.

## Read first

- [Plan, Phase 0](../../plan.md#phase-0---prove-the-risky-assumptions): deliverables, acceptance criteria and the exit gate.
- [Plan, Phase 1](../../plan.md#phase-1---one-task-end-to-end): acceptance criterion 7 and the risk about CI and a signed-in CLI.
- [Design 4.4 Latency](../../design.md#44-latency) and [12 Open technical questions](../../design.md#12-open-technical-questions).
- [CONTRIBUTING.md](../../../CONTRIBUTING.md): how decision records change.
- Every note under `docs/trials/` and `docs/contracts/README.md`.

## Create or change

```text
docs/trials/phase-0-exit.md           the exit note
latency-targets.json                  the latency targets, read by tests
docs/decisions/00NN-*.md              a "Phase 0 result" section in each record a trial covers
docs/decisions/0015-*.md and later    only if a trial replaced a decision
docs/design.md                        only the rows of section 12 that Phase 0 answered, and the text a replaced decision changes
trials/                               deleted, except trials/README.md
```

## Interfaces and data shapes

`latency-targets.json`:

```json
{
  "source": "docs/trials/phase-0-exit.md",
  "targets": {
    "handoff_ms": { "p95": 0, "max": 0 },
    "tool_overhead_ms": { "p95": 0, "max": 0 }
  }
}
```

The zeros are placeholders for the numbers this task fixes.
Later phases add the other measures of [design 4.4](../../design.md#44-latency) to the same file before the phase that introduces each one.

## Steps

1. **Collect the verdicts.**
   In `docs/trials/phase-0-exit.md`, make one table: each trial, each check, pass or fail, and the note it comes from.
2. **Owner decisions.**
   For every failed check whose fallback the plan says the owner decides, stop and ask your supervisor for the owner's decision, with the options from the plan.
   Do not choose for the owner.
3. **Decision records.**
   An accepted record is not rewritten.
   For each record a trial confirmed (0003, 0004, 0005, 0008, 0011 and 0014 at least), append a section "Phase 0 result" with one or two sentences and a link to the trial note.
   For a decision a trial replaced with its fallback, add a new record that supersedes it, set the old record's status to `Superseded by NNNN`, and update the design and the plan in the same pull request.
4. **Open questions.**
   In [design 12](../../design.md#12-open-technical-questions), for each question settled in Phase 0 (the SQLite driver, the durability result, resume reliability, cold start and warm continuation, built-in tools and the gateway), add the answer in one short sentence with a link to the note, and keep the row.
5. **Latency targets.**
   From the measured numbers, fix the Phase 1 targets for hand-off time and tool overhead, and write them to `latency-targets.json`.
   Rule: the target is the measured value of the parts Phase 1 adds up, plus a stated margin, and the exit note shows the arithmetic.
   Hand-off time includes the commit-to-job time from P0-02 and the cold start from P0-04; tool overhead includes no model time.
6. **CI and the model.**
   The plan's Phase 1 risk says CI cannot run a test that needs a model without a signed-in CLI, and Phase 0 decides how.
   Record the decision in the exit note.
   The default, unless a trial shows it cannot work, is a stand-in model endpoint behind the LLM Gateway in CI (built in P1-10), with the live login used only on the owner's machine.
   A login stored as a CI secret would put the owner's plan login on a shared runner, which [decision 0011](../../decisions/0011-model-payment.md) does not allow.
7. **Linger time.**
   Write down the measured warm and cold continuation times; Phase 2 fixes the linger time from them.
8. **Delete the trial code.**
   Record in the exit note the commit hash of `main` that still holds the trial code, so it can be read later.
   Then delete every directory under `trials/`, keep `trials/README.md`, and keep `docs/trials/` and `docs/contracts/`.
   Update `package-lock.json`.
9. **Exit gate.**
   End the exit note with the plan's exit gate as a checklist: every decision a trial covers is confirmed or replaced by its named fallback, and no decision record that blocks Phase 1 is still proposed.

## Acceptance

1. `docs/trials/phase-0-exit.md` has the verdict table, the latency arithmetic, the CI decision and the exit gate checklist with every item checked.
2. `latency-targets.json` holds non-zero targets for `handoff_ms` and `tool_overhead_ms`, and `node -e "const t = JSON.parse(require('fs').readFileSync('latency-targets.json','utf8')); process.exit(t.targets.handoff_ms.p95 > 0 && t.targets.tool_overhead_ms.p95 > 0 ? 0 : 1)"` exits with 0.
3. `git ls-files trials` lists only `trials/README.md`.
4. Every decision record that a trial covered has a "Phase 0 result" section or a superseding record.
5. `npm ci && npm run check && npm run check:boundaries` passes.

## Out of scope

- Any Phase 1 work.
- Changing a decision without the owner's answer.

## Deliverable

One pull request titled `P0-09: Phase 0 exit`.
