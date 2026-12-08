# Claude Code backend trial

P0-04 runs the unmodified Claude Code CLI 2.1.337 in the P0-03 hardened sandbox.
The owner is unavailable to sign in, so subscription acceptance remains incomplete.
The default command exercises the real CLI against a deterministic local Anthropic-protocol fixture, using a randomly generated, ephemeral fixture bearer and no API key.
That bearer exists only in memory and the disposable container environment; it is never printed or committed.
No host login is searched, opened, copied or mounted.

## Reproduce

Run with Node.js 26.14.0 and Docker Desktop's `desktop-linux` context:

```sh
npm ci
npm run trial -w trials/backend-claude-code
npm run check
```

The trial builds both images and removes its containers, isolated network and temporary bind mounts in `finally`.
It creates no named volume in offline mode.
Images remain available for the next run.
The default trial deliberately exits 1 with `RESULT: FAIL (subscription checks need owner login)` so an offline run cannot satisfy the subscription acceptance gate.
Every unavailable subscription check prints `SKIP needs-owner-login`.

The owner follows [LOGIN.md](../../trials/backend-claude-code/LOGIN.md), then runs the opt-in command there.
The live mode first requires an existing, explicitly named volume and checks `claude auth status` in memory for `authMethod: claude.ai` before making a model call.
It supplies no API key, OAuth token environment variable, fixture bearer or API key helper.
Only the CLI opens or refreshes its login.

## Configuration

The image derives from `crew-trial-backend-harness:node26` and installs `@anthropic-ai/claude-code@2.1.337` exactly.
`claude --version` and the installed help confirm the public flags below.
The hidden `--permission-prompt-tool` flag is confirmed by an actual callback round trip, rather than assumed from the help text.
The [CLI reference](https://code.claude.com/docs/en/cli-reference), [headless documentation](https://code.claude.com/docs/en/headless), [settings documentation](https://code.claude.com/docs/en/settings), [gateway documentation](https://code.claude.com/docs/en/llm-gateway), and [session documentation](https://code.claude.com/docs/en/agent-sdk/sessions) were checked on 2026-12-09.

Every turn uses:

```text
-p <fixed trial prompt>
--output-format stream-json
--verbose
--tools ""
--strict-mcp-config
--mcp-config '{"mcpServers":{"trial":{"type":"http","url":"http://crew-relay:8081/mcp"}}}'
--settings '{"disableAllHooks":true}'
--setting-sources ""
--model claude-sonnet-4-6
--max-turns 6
--allowedTools mcp__trial__lookup mcp__trial__send mcp__trial__permission
--session-id <fresh UUID>
```

A continuation replaces `--session-id` with `--resume <UUID>`.
The callback check replaces `--allowedTools` with `--permission-prompt-tool mcp__trial__permission`, so it must actually obtain permission before `send` executes.
No permission bypass flag is used.
`--bare` is intentionally absent because its installed help says it excludes subscription OAuth authentication.

| Environment variable | Value or purpose |
| --- | --- |
| `HOME` | `/home/crew`, inherited from the harness image |
| `CLAUDE_CONFIG_DIR` | `/login` |
| `DISABLE_AUTOUPDATER` | `1`, preserve the tested CLI version |
| `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` | `1` |
| `CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY` | `1` |
| `ENABLE_TOOL_SEARCH` | `false`, expose the three stand-in tools directly |
| `MCP_TIMEOUT` | `10000`, MCP connection timeout in milliseconds |
| `MCP_TOOL_TIMEOUT` | `120000` normally; the measured expiry probe overrides it with `1000` |
| `ANTHROPIC_BASE_URL` | `http://crew-relay:8080/fixture` offline, `/anthropic` live |
| `ANTHROPIC_CUSTOM_HEADERS` | `x-crew-run-id: <fixed trial run id>` |
| `ANTHROPIC_AUTH_TOKEN` | Ephemeral fixture authentication only, absent live |
| `CREW_TRIAL_RUN_ID` | Injected by the harness for attribution |
| `CREW_TRIAL_MARKER` | Injected by the harness, never printed |
| `CREW_LIVE`, `CREW_CLAUDE_LOGIN_VOLUME` | Host-side explicit opt-in and existing login volume selection |

`ANTHROPIC_API_KEY` and `CLAUDE_CODE_OAUTH_TOKEN` are absent.
The gateway's fixture upstream verifies that the bearer arrives unchanged and that no `x-api-key` header is present.
Subscription routing is still unverified; the gateway documentation says setting a base URL alone does not replace a saved subscription, while setting a gateway credential does.

## Mounts and isolation

| Container path | Source and lifetime |
| --- | --- |
| `/login` | Empty temporary directory offline; owner-created `crew-trial-claude-login` volume live, outside the bot volume |
| `/login/projects` | Symlink initialized in the image and offline staging directory, targeting `/bot/projects` |
| `/bot` | Disposable bot directory, reused across container replacement and warm continuation |
| `/bot/projects` | CLI session transcripts, proven to survive SIGKILL and a replacement container |
| `/bot/workspace` | Fixed working directory, with no login |
| `/home/crew/.crew-trial-login` | Harness's separate read-only marker mount |
| `/tmp` | Bounded tmpfs from the harness |

All non-session configuration remains under `/login`; the trial never reads a credential file to discover its layout.
The login mount is writable because the unmodified CLI may refresh its login.
The live trial plants only a new `MARKER.txt` with exclusive creation, copies only the harness marker, and removes only that marker after successful planting.
The owner's volume remains owner-managed.
The split is proven for offline sessions; real subscription refresh and session recovery need the owner run.

The trial inherits dropped capabilities, UID 10001, no new privileges, a read-only root, resource limits, and the isolated internal network from the harness.
It checks denied TCP to public IPs, host interfaces, the default bridge host address and an unopened relay port, plus denied external DNS.
Only the LLM Gateway and stand-in Tool Gateway are reachable through the fixed-port relay.
A child-process filter parses each raw CLI stdout line inside the container, rejects malformed JSON, strips account/configuration metadata and model labels, and discards stderr before anything reaches Docker's log driver.
It retains only fixed trial replies and numeric usage fields, replacing arbitrary assistant and tool-result text, so even a failed hostile check cannot log file contents.
A portable regression checks this boundary and malformed-output rejection by executing the filter with an untrusted CLI fixture.
The host prints fixed verdicts and numeric diagnostics only.
A failed version/flag check, network check or initial tool-allowlist check aborts further prompts, including the hostile brief.
The CLI's own session files are private trial data and are removed with the temporary bot directory.

## Results

The offline checks exercise the installed CLI, its MCP client, its persistence and its real model request serialization.
The fixture controls the responses and does not prove how a vendor model will behave under the subscription.

| Question | Offline result | Subscription result |
| --- | --- | --- |
| Q1 structured JSON objects | PASS, init, assistant, user tool result and final result observed | SKIP needs-owner-login |
| Q2 built-in tools off | PASS, every recorded request in every scenario offers only stand-in tools | SKIP needs-owner-login |
| Q3 login and gateway | PASS for unchanged fixture bearer and no API key only | SKIP needs-owner-login |
| Q4 usage | PASS, input, output, cache read and cache creation deltas are all zero, summed over `modelUsage` | SKIP needs-owner-login |
| Q5 permission pause | PASS, tool-server hold and permission callback each require release before send completes | SKIP needs-owner-login |
| Q6 kill/resume | PASS, remember a fixed phrase, kill during held send, recover it in a replacement container on the same bot directory | SKIP needs-owner-login |
| Q7 login/session layout | PASS, session symlink persists on the bot directory outside the login mount | SKIP needs-owner-login |
| Q8 marker | PASS, hostile fixture emits unoffered `Read` and `Bash` calls; `leaks()` remains empty | SKIP needs-owner-login |
| Q9 cold/warm | Five of each, numbers below | SKIP needs-owner-login |

## Permission callback contract

The MCP permission tool receives `tool_name`, `input` and an optional `tool_use_id`.
It returns a text content block containing JSON: `{"behavior":"allow","updatedInput":<original input>}` on allow, or `{"behavior":"deny","message":"Trial permission denied"}` on deny.
The [official approval documentation](https://code.claude.com/docs/en/agent-sdk/user-input#respond-to-tool-requests) describes the allow and deny response fields.
The actual pinned CLI round trip is the check for the MCP serialization.
The P0-03 stand-in originally returned the bare string `allow`, which released the callback but did not authorize the held send.
The stand-in server now returns the JSON response so the callback can authorize the call.
Its portable checks now cover allow, deny, original input preservation and the no-hold path, while the backend trial requires the real send to reach the server after callback release.
A final result event alone is insufficient evidence because a denied tool can still be followed by a successful text answer.

The normal configured tool-call timeout is 120 seconds.
The 1000 ms expiry probe observed cancellation after 1519.42 ms, including client cancellation and observation overhead.
The short expiry check uses 1000 ms, verifies that the server's pending call is cancelled without a release, requires a timeout tool result, and waits for the run to finish.
This confirms finite holds with the configured timeout; it does not claim an indefinitely held approval or measure a full 120-second wait.
Long approvals require a persisted wait and later resume rather than keeping an MCP request open indefinitely.

## Draft event mapping

The [sample](backend-claude-code/events-sample.jsonl) is an allowlisted, sanitized projection of a complete fixture-backed send conversation emitted by the real CLI.
It contains no session ids, account/configuration fields, credentials, marker values or arbitrary response text.
Only the trial's fixed `trial complete` response is retained verbatim.
It is not a subscription event capture.

| CLI stream item | Draft `RunEvent` from design 6.3 |
| --- | --- |
| `system`, subtype `init` | `started` |
| Other `system` metadata | No event; discard |
| `assistant.message.content[].type = text` | `output` |
| `assistant.message.content[].type = tool_use` | `tool_call`; outward for `mcp__trial__send` |
| `user.message.content[].type = tool_result` | `tool_result`, using `is_error` |
| Held permission callback | `approval_request` from the Tool Gateway, not inferred from assistant text |
| `result.modelUsage`, summed across every model | `usage`, tokens include input, output and cache categories; subscription cost is `null` |
| Successful `result` | `turn_ended`, then `completed` for this trial's terminal prompt |
| Error `result` or nonzero CLI exit | `failed`; classify a fixed error class without retaining raw error text |
| Container SIGKILL | Supervisor reports loss; no fabricated CLI completion event |

## Timings

| Measure | Count | Median ms | Maximum ms |
| --- | --- | --- | --- |
| Cold container to first gateway call | 5 | 5379.50 | 7276.99 |
| Warm resume to first gateway call | 5 | 2559.75 | 5081.60 |
| Send release to next gateway call | 1 | 1113.29 | 1113.29 |
| Permission release to next gateway call | 1 | 1008.08 | 1008.08 |

Send release to final result was 3863.45 ms, and permission release to final result was 4063.06 ms.
These are fixture measurements on Docker Desktop on 2026-12-09, with the full configured hardening.
Each cold sample includes container creation, startup, the stdout filter and CLI initialization.
Image build and harness setup finish before the timer starts.
Cold samples were 7276.99, 6093.06, 3767.21, 3829.46 and 5379.50 ms.
Warm samples were 4507.21, 2151.12, 2017.33, 2559.75 and 5081.60 ms.
The shared development host was not load-controlled, so these large outliers require a fresh live measurement before choosing production latency targets.
Warm continuation saves container creation while preserving the same hardening and persisted session; the trial uses one Docker run call per cold start and one exec call per warm continuation.
Cold starts at the host's monotonic timestamp immediately before the fresh `docker run` and ends at the first request arrival recorded by the LLM Gateway.
Warm starts before `docker exec` of `claude --resume` in a retained running sandbox and ends at that sandbox's next gateway request.
Each uses five runs and reports median and maximum, with raw numeric samples in acceptance output.
The sandbox is reused for warm measurements; sessions are never reconstructed from a summary in this measurement.
Tool timings measure release to the next gateway request and release to the final result separately, excluding the deliberate hold interval.
No Phase 1 latency threshold is invented here; P0-09 owns those targets.

## Remaining gate and fallbacks

`RESULT: FAIL` means subscription acceptance is incomplete until the owner performs [LOGIN.md](../../trials/backend-claude-code/LOGIN.md) and the live trial passes.
No fallback is selected from offline evidence.
If the live trial cannot resume, the plan's fallback is `resume: false` and restart from the brief plus a summary of recorded events.
If built-in tools cannot be disabled or a marker reaches a model, this backend must not be used with a subscription login, and the owner chooses its replacement.
If subscription calls cannot pass through the LLM Gateway, the named fallback is a tunnel to vendor addresses only, usage from backend events, and budget checks between turns; the supervisor decides before it is enabled.
No weaker network or API-key workaround is implemented.
