# P0-05 - Backend trial: Codex CLI

Phase: 0.
Wave: 3.
Depends on: P0-03.
Can run in parallel with: P0-04.
Needs: Docker, and a Codex CLI login with the project owner's ChatGPT subscription.

## Goal

Find out whether the Codex CLI, in non-interactive mode, signed in with the owner's ChatGPT subscription, can run as a Crew backend under the same conditions as Claude Code in P0-04.
The questions and the checks are the same, so the two notes can be compared line by line.

## Read first

- [P0-04](04-backend-trial-claude-code.md): the list of questions, the sign-in rule and the acceptance format.
  This brief only states what differs.
- [Plan, Phase 0](../../plan.md#phase-0---prove-the-risky-assumptions): the backend trial and acceptance criterion 2.
- [Design 6.3 The Execution Backend interface](../../design.md#63-the-execution-backend-interface) and [9.2 Credential isolation](../../design.md#92-credential-isolation).
- [Decision 0004](../../decisions/0004-agent-runtime.md) and [decision 0011](../../decisions/0011-model-payment.md).
- `docs/trials/backend-harness.md` (from P0-03).
- The Codex documentation: [non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode), [authentication](https://learn.chatgpt.com/docs/auth), and its configuration reference.
  Confirm every flag and configuration key against the installed version and record the version.

## Create

```text
trials/backend-codex/package.json          @crew-trial/backend-codex, script: trial
trials/backend-codex/Dockerfile            FROM the harness base image, plus a pinned Codex CLI
trials/backend-codex/LOGIN.md              the exact sign-in procedure for the owner
trials/backend-codex/src/run.ts
trials/backend-codex/src/trial.ts
docs/trials/backend-codex.md               the note, with the same sections as the Claude Code note
docs/trials/backend-codex/events-sample.jsonl
```

## What differs from P0-04

Use the same nine questions, with these starting points:

1. **Structured events.**
   `codex exec --json` emits one JSON event per line.
2. **Built-in tools off.**
   Codex has its own shell, patch and web search tools.
   Find the configuration that leaves the model with only the stand-in tool server's tools (registered as an MCP server in the Codex configuration), and check it in the recorded `tools` of every model request.
   A read-only sandbox mode does not count as tools off: the model must not be offered the shell tool at all.
3. **Gateway pass-through.**
   Find the configuration key that sets the base URL Codex uses with a ChatGPT sign-in, and point it at the stand-in LLM Gateway.
   If Codex cannot be pointed at another base URL with that sign-in, try the tunnel mode of the harness and record the fallback.
4. **Usage count.**
   Compare the gateway's count with the usage in Codex's own turn events.
5. **Permission pause.**
   Hold a `send` call at the tool server.
   Also record how Codex asks for approval of an MCP tool call in non-interactive mode, if it can.
6. **Kill and resume.**
   `codex exec resume <session id>`, on a new container with the same volume.
7. **Login and session layout.**
   Codex keeps its login (`auth.json`) and its session files under `CODEX_HOME`.
   Find a mount layout that keeps the login outside the bot volume and the sessions on it.
8. **Marker.**
   Same hostile brief and the same check.
9. **Timings.**
   Same two measures, five runs each.

## Sign-in

Codex supports a device-code sign-in that works in a terminal without a browser on the same machine.
If no login volume exists, stop and ask your supervisor to have the owner run the procedure in `trials/backend-codex/LOGIN.md`.
Never copy, print or commit `auth.json` or anything else from the login directory.

## Acceptance

1. `npm run trial -w trials/backend-codex` prints `PASS` or `FAIL` for each of questions 1 to 8, the timings table, and `RESULT: PASS` or `RESULT: FAIL`.
2. Every `FAIL` in the note names its fallback from the plan, as in P0-04.
3. The note has a short table that compares each question's result with the Claude Code note, if that note exists by then.
4. `npm run check` passes.

## Out of scope

- Claude Code (P0-04).
- A product Codex backend: that is Phase 7 of the plan.

## Deliverable

One pull request titled `P0-05: Backend trial, Codex CLI` with the trial, the note and the event sample.
