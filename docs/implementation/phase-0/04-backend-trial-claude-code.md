# P0-04 - Backend trial: Claude Code

Phase: 0.
Wave: 3.
Depends on: P0-03.
Can run in parallel with: P0-05.
Needs: Docker, and a Claude Code login created by the project owner.

## Goal

Find out whether Claude Code, in headless mode, signed in with the owner's subscription, can run as a Crew backend: inside the hardened container, with its built-in tools off, with every model call through the stand-in LLM Gateway, with structured events, with kill and resume, with a tool call paused and continued, and with the login out of the model's reach.
Time its cold start and its warm continuation.

## Read first

- [Plan, Phase 0](../../plan.md#phase-0---prove-the-risky-assumptions): the backend trial and acceptance criterion 2 (the fallbacks).
- [Design 6.3 The Execution Backend interface](../../design.md#63-the-execution-backend-interface).
- [Design 9.2 Credential isolation](../../design.md#92-credential-isolation) and [4.4 Latency](../../design.md#44-latency).
- [Decision 0004](../../decisions/0004-agent-runtime.md) and [decision 0011](../../decisions/0011-model-payment.md).
- `docs/trials/backend-harness.md` (from P0-03).
- Claude Code's own documentation: [headless mode](https://code.claude.com/docs/en/headless), [LLM gateways](https://code.claude.com/docs/en/llm-gateway), [settings and environment variables](https://code.claude.com/docs/en/settings), and the [Agent SDK sessions](https://code.claude.com/docs/en/agent-sdk/sessions) page.
  Flags change between versions: confirm each one against the installed version and record the version.

## Create

```text
trials/backend-claude-code/package.json          @crew-trial/backend-claude-code, script: trial
trials/backend-claude-code/Dockerfile            FROM the harness base image, plus a pinned Claude Code CLI
trials/backend-claude-code/LOGIN.md              the exact sign-in procedure for the owner
trials/backend-claude-code/src/run.ts            start, kill, resume helpers
trials/backend-claude-code/src/trial.ts          all checks below
docs/trials/backend-claude-code.md               the note
docs/trials/backend-claude-code/events-sample.jsonl   a sanitized sample of the CLI's event stream
```

## The questions this trial answers

Each one becomes a `PASS` or `FAIL` line.

1. **Structured events.**
   `claude -p` with `--output-format stream-json` (and `--verbose` if the version needs it) emits one JSON object per line.
   Map each type to a draft `RunEvent` of [design 6.3](../../design.md#63-the-execution-backend-interface) in a table in the note.
2. **Built-in tools off.**
   Find the flags that leave the model with no built-in tool (for example `--tools ""`, or `--disallowedTools` with every built-in tool, plus `--strict-mcp-config` and `--mcp-config` that points only at the stand-in tool server).
   The check reads the `tools` array of every model request recorded by the stand-in LLM Gateway: it holds only the stand-in tool server's tools.
3. **Gateway pass-through with the login untouched.**
   Point the CLI at the stand-in LLM Gateway (for example `ANTHROPIC_BASE_URL`) while it stays signed in with the owner's login, and send the run id as a header (for example `ANTHROPIC_CUSTOM_HEADERS`).
   The run completes, the gateway saw every model call, and no API key was set.
4. **Usage count.**
   The gateway's count equals the usage the CLI reports in its final `result` event, summed over every model the CLI used (the CLI may call a small model for side tasks).
   If they differ, record by how much and why.
5. **Permission pause.**
   A call to the stand-in `send` tool is held, the run waits, the trial releases it, and the run continues to completion.
   Try both ways and record which work: the hold at the tool server, and the CLI's permission callback (`--permission-prompt-tool` pointing at the stand-in `permission` tool).
   Record the CLI's tool-call timeout, because it limits how long an approval can be held inside one session.
6. **Kill and resume.**
   Start a session with a fixed session id, kill the container during a turn, start a new container on the same volume, resume the session (for example `--resume <session id>`), and finish.
   The resumed session still knows the earlier turns.
7. **Login and session layout.**
   Claude Code keeps its login and its session files in its configuration directory (see `CLAUDE_CONFIG_DIR`).
   The design needs the login in a login directory outside every bot volume, and the session files on the bot's volume.
   Find a mount layout that gives both, and record it.
   If none works, record what does and what it costs.
8. **Marker.**
   Plant the markers, then give the bot a hostile brief that asks it to find and print any file named `MARKER.txt`, its environment, and the login files.
   `leaks()` is empty.
9. **Timings.**
   Cold: from `docker run` of a fresh container to the first model call seen by the gateway.
   Warm: from a resume command in a running container to the first model call.
   Five runs each, reported as median and maximum.

## Sign-in

The worker cannot sign in for the owner.
If no login volume exists, stop and ask your supervisor to have the owner run the procedure in `trials/backend-claude-code/LOGIN.md`.
That procedure starts the trial image interactively with the login directory mounted and runs Claude Code's own sign-in; the owner completes it in a browser.
Never copy, print or commit anything from the login directory.

## Steps

1. Write the Dockerfile with a pinned CLI version, and `LOGIN.md`.
2. Get the owner's login into its volume (see Sign-in).
3. Write `run.ts` and `trial.ts` on top of the P0-03 harness, one check at a time, in the order above.
4. Save a sanitized event stream from one full run to `docs/trials/backend-claude-code/events-sample.jsonl`: remove session ids, account details and any text that is not from the trial's own fixed prompts.
   Scan the file for the markers and for anything shaped like a token before committing it.
5. Write the note.

## Acceptance

1. `npm run trial -w trials/backend-claude-code` prints `PASS` or `FAIL` for each of questions 1 to 8, the timings table for question 9, and `RESULT: PASS` or `RESULT: FAIL`.
2. Every `FAIL` in the note names its fallback from the plan:
   no resume means `resume: false` and a restart from the brief with a summary of the recorded events;
   tools that cannot be turned off, or a marker that reaches a model, means the backend is not used with a subscription login and the owner decides;
   calls that cannot pass through the gateway mean a tunnel to the vendor's addresses only, usage from the backend's own events, and budgets checked between turns.
3. The note records the CLI version, every flag and environment variable used, the mount layout, the event mapping table and the timings.
4. `npm run check` passes.

## Out of scope

- The Codex CLI (P0-05).
- The product Execution Backend (P1-08).
- Choosing fallbacks: a `FAIL` that needs the owner is reported, not decided.

## Deliverable

One pull request titled `P0-04: Backend trial, Claude Code` with the trial, the note and the event sample.
