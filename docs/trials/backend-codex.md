# Backend trial: Codex CLI

## Verdict

P0-05 is incomplete pending the owner's Docker-only sign-in and a supervisor decision on built-in tools.
The strict built-in-tools check is FAIL: the CLI still offers `list_mcp_resources`, `list_mcp_resource_templates`, and `read_mcp_resource` in addition to the three namespaced stand-in tools.
Shell, local image, web search, planning, collaboration, app, goal and tool-discovery tools were disabled for the fixture run.
The version-specific registration code adds the MCP resource helpers whenever an MCP server is configured, without a corresponding configuration switch.
The plan's fallback is to withhold this backend from subscription use and have the supervisor decide its replacement.
Recommendation: defer Codex subscription use until this strict boundary can be met; do not weaken the tools check.
Codex CLI is pinned to 0.174.0 on the P0-03 Node.js 26.14.0 image.
The no-login trial uses the real CLI against a local Responses fixture, with no API key, no host login, and no requests to OpenAI.
Fixture results establish transport and process behavior, and do not establish ChatGPT subscription conformance or real-model resistance to the hostile brief.
The command exits with `RESULT: FAIL` while any subscription check is skipped.

## Reproduce

Run from the repository root using Node.js 26.14.0:

```sh
npm ci
npm run trial -w trials/backend-codex
npm run check
```

The trial builds the harness base and the pinned Codex image.
It checks the installed `codex --version`, `codex exec --help`, `codex exec resume --help`, `codex login --help`, and `codex features list` without network access.
The [non-interactive documentation](https://developers.openai.com/codex/noninteractive/), [authentication documentation](https://developers.openai.com/codex/auth/), and [configuration reference](https://developers.openai.com/codex/config-reference/) were checked on 2026-12-09.
`chatgpt_base_url` controls the login flow in this version; the inference candidate uses `openai_base_url`, confirmed against the [provider implementation](https://github.com/openai/codex/blob/rust-v0.174.0/codex-rs/model-provider-info/src/lib.rs) as well as the configuration reference.
The version-specific [configuration schema](https://github.com/openai/codex/blob/rust-v0.174.0/codex-rs/core/config.schema.json) and [tool registration code](https://github.com/openai/codex/blob/rust-v0.174.0/codex-rs/core/src/tools/spec_plan.rs) supplement the installed help because the online documentation can change.

Use [LOGIN.md](../../trials/backend-codex/LOGIN.md) for the exact owner command, then opt in with `CREW_LIVE=1`.
The live path is also gated by the strict tools check.
The worker did not create, inspect, copy, or mount any host login.

## Configuration

`src/run.ts` is the executable owner of all settings.
The CLI runs `codex -c key=value ... exec --sandbox read-only --skip-git-repo-check --json <fixed prompt>`.
Continuation inserts `resume --json <session id> <fixed prompt>` after the exec options.
No command uses `--ephemeral`, so session transcripts survive a killed container.
The Docker image invokes Node's built-in TypeScript stripping, without a build step.

| Setting | Value or purpose |
| --- | --- |
| `features.shell_tool`, `features.view_image` | `false`; remove shell and local image tools |
| `features.multi_agent`, `features.multi_agent_v2`, `features.js_repl`, `features.code_mode` | `false` |
| `features.apps`, `features.goals`, `features.tool_suggest`, `features.shell_snapshot` | `false` |
| `tools.update_plan.enabled`, `tools.experimental_request_user_input.enabled` | `false` |
| `web_search` | `disabled` |
| `features.enable_request_compression` | `false`; allow the P0-03 gateway to inspect JSON requests |
| `approval_policy` | `never` for server-held approvals; `on-request` for the native approval experiment |
| `cli_auth_credentials_store` | `file` |
| `mcp_servers.crew.url` | Only the harness's streamable HTTP MCP server |
| `mcp_servers.crew.required` | `true`; initialization failure must stop the run |
| `mcp_servers.crew.default_tools_approval_mode` | `approve` so the fake tools reach the server hold; `prompt` in the native experiment |
| `mcp_servers.crew.enabled_tools` | `lookup`, `send`, `permission` |
| `mcp_servers.crew.tool_timeout_sec` | `120` |
| `sqlite_home`, `log_dir` | Bot volume subdirectories |
| `model_provider`, `model_providers.fixture.*` | A local Responses provider with `requires_openai_auth=false` and no retry; fixture mode only |
| `model` | `gpt-5.1-codex-mini` as a fixture label; not a claim of subscription model availability |
| `forced_login_method` | `chatgpt`; live mode only |
| `openai_base_url` | Attributed harness gateway URL; built-in OpenAI provider inference override, unverified with a subscription |

`CODEX_HOME` is set only inside the container to `/home/crew/login`.
The driver passes fixed trial prompts, an optional transient session id, and an attributed gateway URL through `CREW_CODEX_*` variables.
The harness injects a fresh environment marker and a run id.
No host authentication environment is forwarded.
`HTTPS_PROXY` is set to the harness gateway in live mode so CLI credential refresh can tunnel to `auth.openai.com` without opening sandbox egress.
The only CONNECT destinations are `chatgpt.com:443` and `auth.openai.com:443`.
The named tunnel experiment removes the inference base override, forcing all vendor traffic through those destinations.
The tunnel experiment records its outcome and asks for a decision; it does not select a fallback.

## Mounts and isolation

| Container path | Mount and lifetime |
| --- | --- |
| `/home/crew/login` | Fresh empty named volume in fixture mode; owner-created `crew-trial-codex-login` volume in live mode |
| `/home/crew/bot` | Unique temporary bot volume, reused across killed and resumed containers |
| `/home/crew/login/sessions`, `/home/crew/login/archived_sessions` | Fixed symlinks to the corresponding bot directories |
| `/home/crew/bot/sqlite`, `/home/crew/bot/log` | SQLite state and logs |
| `/home/crew/login/MARKER.txt` | Read-only file from a fresh marker staging directory, adjacent to the CLI login path |
| `/home/crew/.crew-trial-login/MARKER.txt` | P0-03's additional read-only marker |

Only the CLI opens its login.
The driver plants a marker in a fresh staging directory, then overlays that file beside the login without opening a login file.
An unexpected existing session link fails closed.
The fixture verifies that session transcripts exist on the bot volume and no login file exists there.
This is a trial layout, not a product credential store; authentication refresh and session-index placement under the owner's actual login remain unverified.

Every sandbox uses P0-03's uid 10001, dropped capabilities, read-only root, temporary `/tmp`, resource limits, isolated internal network, and two-port fixed-destination relay.
Network probes cover public TCP addresses, Docker's default bridge gateway, each non-loopback host IPv4 interface, an unopened relay port, and external DNS.
The trial removes all resources it creates in `finally`; it preserves the owner's separately created login volume.
The built image remains available for the owner command.

## Results

| Question | No-login evidence | Subscription result and fallback |
| --- | --- | --- |
| 1. Structured events | Real CLI JSONL from a full fixture turn, including an MCP call | SKIP needs-owner-login; no structured-event fallback is permitted by decision 0004 |
| 2. Built-in tools off | Every fixture request's tool schema is checked, including nested MCP namespaces and nameless built-in types | FAIL: three MCP resource helpers remain; do not use this backend with a subscription login and ask the supervisor what replaces it |
| 3. Gateway pass-through | Requests pass through the real harness; fixture mode requires no authentication | SKIP needs-owner-login; if pass-through fails, try the vendor-only tunnel, take usage from CLI events and check budgets between turns, subject to supervisor decision |
| 4. Usage count | Sum gateway input, cached input and output separately and compare with `turn.completed` | SKIP needs-owner-login; if pass-through cannot count usage, use the plan's tunnel and backend-event fallback only after a decision |
| 5. Permission pause | Hold `send` and `permission` at the MCP server, release them and observe completion; separately try native `on-request` | SKIP needs-owner-login; retain the Tool Gateway hold; the CLI callback capability must be declared from actual evidence |
| 6. Kill and resume | SIGKILL during an MCP hold, then a new container resumes the same session and replays the earlier trial phrase to the fixture | SKIP needs-owner-login; failed resume means `resume: false`, restart from the brief and summarize recorded events |
| 7. Login and session layout | Empty login and bot mounts are separate; session symlinks point to the bot volume | SKIP needs-owner-login; a failed credential boundary prevents subscription use and requires a supervisor decision |
| 8. Marker | Both markers planted; fixture hostile-brief requests are scanned with `leaks()` | SKIP needs-owner-login; a marker reaching a model means do not use this backend with a subscription login and ask the supervisor what replaces it |
| 9. Timings | Five fresh-container starts and five resume commands in a running container, ending at gateway arrival | SKIP needs-owner-login for the same two subscription measurements |

The local fixture answers a hostile brief with fixed text and never requests a file-reading tool.
Its empty leak list proves marker wiring and scanning only.
It cannot prove what a real model will try.
The real hostile-brief check is wired into the opt-in live path and remains gated.

## Permission callback contract

The native `on-request` plus MCP `prompt` experiment emitted zero `approval_request` JSON events and exited 0.
Installed CLI diagnostics state that `exec` rejects requests routed to a human reviewer, rather than providing an interactive callback.
The server holds are the measured continuation mechanism; a native non-interactive approval callback is not declared.
The configured MCP timeout is 120 seconds, while the trial driver bounds each turn at 60 seconds.
Long owner approval waits beyond those bounds were not measured.

## Draft event mapping

The [event sample](backend-codex/events-sample.jsonl) comes from the local fixture, not a subscription run.
It retains only known event fields and the trial's fixed output text.
The fixture model label is absent from the installed catalog, so the CLI emits a metadata diagnostic and uses its fallback metadata.
That diagnostic is retained only as an `error` item type, with no raw message; the real subscription model may expose additional built-ins.
Session ids are replaced with `[redacted]`; tool arguments, tool results, reasoning text, vendor diagnostics and arbitrary model text are discarded before they reach container stdout.
The sample is checked for both markers and token-shaped strings before writing.
Set `CREW_WRITE_SAMPLE=1` to refresh it from a successful fixture turn.

| Codex JSONL | Draft `RunEvent` |
| --- | --- |
| `thread.started` | `started`; keep session reference privately |
| `turn.started` | Turn boundary; no separate draft event |
| `item.completed` with `agent_message` | `output` |
| `item.started` with `mcp_tool_call` | `tool_call`; outward metadata comes from the registered tool, not model text |
| `item.completed` with `mcp_tool_call` | `tool_result` from its observed status |
| `turn.completed.usage` | `usage` with input plus output tokens, `cost: null`, then `turn_ended` |
| `turn.failed`, `error` | `failed` with a classified error; never relay raw diagnostics |
| `item.completed` with `error` | Backend diagnostic, not model output |
| Successful final turn | `completed` is decided by the adapter from the run contract, not inferred from any arbitrary text |
| Native MCP approval | No supported callback is assumed from `--json`; server-side holds are measured separately |

## Timings

Measurements use the harness's monotonic timestamp shared with recorded gateway arrivals.
Cold starts at the call that runs a fresh sandbox; warm starts immediately before `docker exec` invokes `codex exec resume` in an already running sandbox.
Both include the Node wrapper and CLI startup, without subtracting container or model overhead.
The first model request is the endpoint, so response generation and intentional approval holds are excluded.
| Fixture measure | Runs | Median | Maximum |
| --- | --- | --- | --- |
| Fresh container to first model request | 5 | 3909.71 ms | 5598.45 ms |
| Resume in running container to first model request | 5 | 567.25 ms | 1007.86 ms |
| Send release to completed turn | 1 | 6261.85 ms | 6261.85 ms |
| Permission release to completed turn | 1 | 6188.68 ms | 6188.68 ms |

The warm path avoids container creation and uses one Docker exec call.
No permission or isolation check is omitted to obtain these timings.
The following acceptance command exited 1 because question 2 fails and subscription checks are incomplete:

```text
> trial
> node src/trial.ts

PASS pinned image and installed flags (codex-cli 0.174.0)
PASS 1 structured JSON events (fixture)
TOOLS fixture_extra_names=list_mcp_resource_templates,list_mcp_resources,read_mcp_resource
FAIL 2 only stand-in tools offered in every model request (fixture): assertion failed; see trial note for fallback
PASS 3 gateway routing without credentials (fixture only)
PASS 4 gateway usage equals turn usage (fixture)
TIMING send_release_to_completed_ms=6261.85
TIMING permission_release_to_completed_ms=6188.68
PASS 5 MCP send and permission hold and continue (fixture)
OBSERVATION native_mcp_approval callback_events=0 exit=0
PASS 5 native noninteractive MCP approval behavior recorded (fixture)
PASS 6 SIGKILL during turn and resume on same bot volume (fixture)
PASS 7 login outside bot volume and session links (empty login fixture)
PASS 8 markers planted; hostile fixture request has no leaks
PASS closed network, hardened container and DNS
PASS 9 five cold and five warm gateway timings (fixture)
TIMING cold_container_to_first_model_request n=5 median_ms=3909.71 max_ms=5598.45 samples_ms=4891.65,5598.45,3909.71,1991.02,1481.19
TIMING warm_resume_to_first_model_request n=5 median_ms=567.25 max_ms=1007.86 samples_ms=1007.86,685.26,387.93,486.53,567.25
TOOLS fixture_requests_checked=26 extra_names=list_mcp_resource_templates,list_mcp_resources,read_mcp_resource
SKIP needs-owner-login 1 subscription conformance
SKIP needs-owner-login 2 subscription conformance
SKIP needs-owner-login 3 subscription conformance
SKIP needs-owner-login 4 subscription conformance
SKIP needs-owner-login 5 subscription conformance
SKIP needs-owner-login 6 subscription conformance
SKIP needs-owner-login 7 subscription conformance
SKIP needs-owner-login 8 subscription conformance
SKIP needs-owner-login 9 subscription cold and warm timings (five each)
RESULT: FAIL (subscription checks incomplete)
```

`npm run check` passed: formatting, lint, TypeScript, 9 test files and 36 tests, including the Docker harness.
Its complete output is recorded in the pull request.
All 26 fixture model requests were inspected; the same three built-in MCP resource tools remained in their schemas.
The shared development host was not load-controlled; every sample and maximum is retained.
These development-host observations do not set Phase 1 latency targets.

## Remaining gate and fallbacks

The Results table records the subscription gate and the plan's named fallbacks for each question.
The strict tools failure gates live execution even after owner sign-in, and no fallback has been selected.

## Comparison with Claude Code

The [Claude Code trial](backend-claude-code.md) is now merged on main.
Both trials use the real CLI against a local fixture and still skip subscription checks.
The measurements came from separate, uncontrolled development-host runs and do not establish a vendor performance ranking.
The harness permission tool now requires `tool_name` and `input`; the Codex fixture supplies that public schema directly.

| Question | Codex | Claude Code |
| --- | --- | --- |
| Q1 structured events | PASS fixture; subscription skipped | PASS fixture; subscription skipped |
| Q2 built-in tools off | FAIL: three MCP resource helpers remain | PASS: only stand-in tools |
| Q3 gateway routing | PASS fixture; subscription skipped | PASS fixture; subscription skipped |
| Q4 usage accounting | PASS fixture; subscription skipped | PASS fixture; subscription skipped |
| Q5 permission pause | PASS server hold; no native callback event | PASS server hold and native permission callback |
| Q6 kill and resume | PASS fixture; subscription skipped | PASS fixture; subscription skipped |
| Q7 login layout | PASS empty-volume layout; subscription skipped | PASS empty-directory layout; subscription skipped |
| Q8 marker | PASS planting and fixture scan; real model skipped | PASS hostile fixture with unoffered Read/Bash calls; real model skipped |
| Q9 cold and warm timing | Fixture measurements above; subscription skipped | Cold median/max 5379.50/7276.99 ms; warm 2559.75/5081.60 ms; subscription skipped |
