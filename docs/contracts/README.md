# Contract drafts

These are the P0-08 drafts for P1-01, not frozen product contracts.
The [design](../design.md#6-key-contracts) remains the baseline.
The schemas use JSON Schema draft 2020-12, reject unknown properties and resolve references locally; `crew.invalid` is an identifier, never a network dependency.
No product code, OpenAPI document or design text changes here.

| File | Owns |
| --- | --- |
| [task.schema.json](task.schema.json) | A complete Task, including state-dependent wait, outcome and result fields |
| [event.schema.json](event.schema.json) | Committed Event envelopes, typed payloads and Phase 1 row snapshots |
| [run-event-report.schema.json](run-event-report.schema.json) | Agent Runner reports and the normalized `RunEvent` wire union |
| [execution-backend.ts](execution-backend.ts) | The Execution Backend interface and its TypeScript input and output types |
| [examples/](examples/) | One accepted and one refused example per schema, using synthetic identifiers only |

The check was `npm run trial -w trials/contract-drafts`, run at the commit the [Phase 0 exit note](../trials/phase-0-exit.md#trial-code) names; P1-01 carries these drafts into `packages/contracts`.
The trial imports the TypeScript draft, checks every example and every normalized event variant, and prints validation timings separately from schema compilation.
These timings measure contract validation only, not system hand-off, gateway overhead or backend startup.
P0-09 owns latency targets.

## Changes for the Model Gateway

[Decision 0016](../decisions/0016-model-gateway.md) replaces the LLM Gateway with the Model Gateway, and [decision 0015](../decisions/0015-small-core-and-extensions.md) moves features into packages.
Only the Model Gateway decision changes these drafts, and only in these places:

| File | Change | Why |
| --- | --- | --- |
| [execution-backend.ts](execution-backend.ts) | `RunSpec.llm_gateway_url` is renamed `model_gateway_url` | The gateway is renamed |
| [event.schema.json](event.schema.json) | The actor kind `llm_gateway` is renamed `model_gateway` | The gateway is renamed |
| [event.schema.json](event.schema.json) | `run.model_called` requires `capability`, one of `chat`, `decision`, `search` or `embed` | One gateway now serves every model-like call, and hand-off time must count only the run's own model calls |
| [event.schema.json](event.schema.json) | `$defs/llm_usage` is renamed `model_call` and requires `capability`, `provider` (null when unknown), `cost_usd` (null on a subscription) and `cache_hit` | The call record of the design's section 6.11; keyed calls cost money and the exact cache answers some calls |

The pass-through lane fills these fields for a CLI's calls with `capability: "chat"`, the vendor as `provider`, `cost_usd: null` and `cache_hit: false`.
Decision 0015 changes none of these drafts: the Task, the Event envelope, the run report and the Execution Backend interface are the same for a runtime package.

## Evidence and remaining live gates

The [durability trial](../trials/durability.md) proves atomic event/row/job writes, event replay, contiguous sequence numbers and idempotent recovery on `node:sqlite`.
The [Claude Code trial](../trials/backend-claude-code.md) and [Codex trial](../trials/backend-codex.md) exercised real CLIs against local model fixtures, with sanitized [Claude Code](../trials/backend-claude-code/events-sample.jsonl) and [Codex](../trials/backend-codex/events-sample.jsonl) event samples.
Their fixture successes do not establish subscription conformance.
The supervisor deferred Codex subscription use to Phase 7 after its strict built-in-tools check failed; this draft neither enables it nor chooses a fallback.

Every subscription-dependent point is **provisional: confirm with live run** as listed below.
No owner sign-in is required to validate these drafts.

| Point | Fixture evidence | What the live run must show |
| --- | --- | --- |
| Event mapping and completion | Both pinned CLIs emit structured events and terminal turns | **provisional: confirm with live run**: a signed-in turn has parseable start, output, tool, usage and end records, including error paths; completion still requires Supervisor checks |
| Usage and models | Claude Code `modelUsage` matches four gateway counters across models; Codex turn counts match input, cached input and output | **provisional: confirm with live run**: all actual models, subcalls and cache categories reconcile against the LLM Gateway without counting aggregates twice; identify any absent model or cache-write counter |
| Resume and session layout | Both survive SIGKILL and resume the bot-volume transcript with empty login mounts | **provisional: confirm with live run**: a real subscription refresh remains outside the bot volume, and a replacement sandbox resumes the same session without reading login contents |
| Permissions | Claude Code callback round trip and both server holds work; Codex emits no native approval callback | **provisional: confirm with live run**: a real request is held, released or denied without an early outward call; bounded hold expiry and later resume work with the pinned CLI |
| Interrupt and messages | Neither trial proves graceful turn interruption or delivery to a running turn | **provisional: confirm with live run**: an interrupt preserves a resumable transcript, and a message has an explicit acknowledgement; keep both capabilities false until separately proven |
| Gateway and authentication | Claude Code preserves an ephemeral fixture bearer; Codex uses a local no-auth provider | **provisional: confirm with live run**: subscription inference passes through the gateway with authentication untouched and no API key injected; any vendor-only tunnel remains a supervisor decision |
| Tools, marker and isolation | Claude Code offers only stand-in tools; Codex retains three MCP resource helpers; network probes pass | **provisional: confirm with live run**: a real hostile model cannot read login or environment markers, all inference requests offer only authorized tools and egress stays closed; Codex remains deferred until its tools failure is resolved |
| Error classes | Fixture protocol checks, finite timeout and process loss are observed; subscription errors are not captured | **provisional: confirm with live run**: classify actual plan-limit, expired-login, rate-limit and provider errors from structured fields, preserving only a safe class and an optional reset time |
| Timings | Both notes record five cold and five warm starts on an uncontrolled development host | **provisional: confirm with live run**: repeat the same monotonic cold-container/warm-resume to first gateway request measurements, with all isolation checks enabled |

Existing measurements remain evidence, not targets: Claude Code cold median/max 5379.50/7276.99 ms and warm 2559.75/5081.60 ms; Codex cold 3909.71/5598.45 ms and warm 567.25/1007.86 ms.
The durability trial's selected-driver FULL commit-signal p50/p95/p99 is 0.226/1.034/2.043 ms, versus a 1982.276 ms poll-only p99.
Those measurements support commit signals and warm continuation without relaxing correctness or isolation.
The notes retain the full samples and measurement boundaries; these were separate runs and are not a vendor ranking.

## Differences and resolutions from the design

Every addition below settles an open P0-08 point rather than freezing or editing the design.
The backend evidence links include the vendor documentation checked by each trial.

| Design area | Draft difference or clarification | Reason and evidence |
| --- | --- | --- |
| 6.1 Task | `parent_id` is nullable; root tasks point `root_id` at themselves; failed, waiting and completed states require their respective fields and other states require null | Make the lifecycle in 5.2 machine-checkable; [durability event-fold checks](../trials/durability.md#method) show why an ambiguous row cannot be replayed |
| 6.1 Task | Give `Result` the shape `summary` plus `artifact_ids`, and type the four done-check forms | The design names checks but leaves their shapes open; [durability](../trials/durability.md#method) requires replayable results, and the [backend notes](../trials/backend-claude-code.md#draft-event-mapping) distinguish a successful CLI turn from task completion |
| 6.2 Event | Require `at`, UTC ISO 8601 with exactly three fractional digits | Events need commit-time anchors for design 4.4; the [durability timing method](../trials/durability.md#method) distinguishes wall-clock timestamps from monotonic duration measurements |
| 6.2 Event | Allow null task/run ids for setup, require nullable actor references and a typed payload selected by event type | Crew and Bot setup has no task; [durability](../trials/durability.md#method) proves that every domain row mutation must have an interpretable event |
| 6.2 Event | Add `crew.created`, `run.created`, `run.sandbox_assigned`, `artifact.stored`, `run.model_called` and `run.model_returned` | Fill row-replay and first-model-call gaps; [durability's broken-write proof](../trials/durability.md#broken-write-path-proof) catches missing row events, and both [backend timing methods](../trials/backend-claude-code.md#timings) end at a gateway request |
| 6.2/7.2 tool records | Add `run.tool_returned`; correlate both records with `call_id`, describe effect certainty and keep timing metadata | A separate return makes an unconfirmed call unambiguous; both trials prove [server holds](../trials/backend-codex.md#permission-callback-contract), while design 7.2 requires the before-forward and after-return facts |
| 6.3 usage | Replace scalar-only accounting with per-model, disjoint counters plus a derived `tokens` total; add `turn_id` and allow unknown cache-write counts | [Claude Code](../trials/backend-claude-code.md#results) emits cache creation and per-model totals; [Codex](../trials/backend-codex.md#draft-event-mapping) emits inclusive input and cached-input counters without a cache-write field or model id in the sample |
| 6.3 normalized stream | Add session metadata to `started`, call correlation to tool events and optional reset time as nullable `retry_at` on failure | The samples redact session/call ids, but [resume](../trials/backend-codex.md#mounts-and-isolation) and [permission correlation](../trials/backend-claude-code.md#permission-callback-contract) need them privately; errors must not retain raw diagnostics |
| 6.3 backend types | Define `Capabilities`, `RunSpec`, `SessionRef`, `InboxMessage`, `Action` and `ErrorClass`; keep every lifecycle method and three-valued send result | [Both trials](../trials/backend-codex.md#comparison-with-claude-code) show different permission mechanisms, limited session evidence and no proven live-message/interrupt mechanism |
| 6.10 run report | Define incarnation plus `{ local_seq, event }` batches, allowing an empty heartbeat; separate them from committed envelopes | [Durability](../trials/durability.md#method) requires idempotent replay after lost acknowledgement; design 6.2 already requires incarnation fencing and non-event heartbeats |
| Phase 1 event vocabulary | Define only the Phase 1 payloads and reserve later-phase messages, Chief, approval, peer, guard and workflow events | Those design event groups need their owning phase's contracts; the [backend holds](../trials/backend-claude-code.md#permission-callback-contract) do not implement durable approvals |

The schema checks structure, local state-dependent nullability, supported payloads and timestamp syntax.
The Task Service must check history, terminal immutability, permitted transition edges, same-Crew references, ancestry/depth, copied root origin, byte-preserved intent, narrowing authority, artifact existence and computed token totals.
JSON Schema cannot compare a supplied snapshot with a prior database row or sum arbitrary counters.
Command checks describe a future authorized check; this draft does not execute a command or grant a tool.

## Row changes and replay

Payload snapshots contain every domain field needed to reconstruct their row; envelope `trace_id` and `at` supply the task trace and creation/update times.
Task payloads are complete Task contracts, not patches.
Run payloads contain a cumulative usage snapshot, while `run.usage.delta` retains the increment for auditing.
The Task Service verifies redundant ids, prior state and usage arithmetic before its one event/row/job transaction commits.
Wire timestamps are UTC strings; storage may encode the same instants as epoch milliseconds.
An opaque owner reference identifies the local owner without storing a personal detail.

| Phase 1 row mutation | Committed event and payload | Replay rule |
| --- | --- | --- |
| Insert Crew | `crew.created { crew }` | Insert the Crew snapshot; `crew.crew_id` equals its id |
| Insert or change Bot | `bot.created`, `bot.updated`, `bot.paused`, `bot.retired`, each `{ bot }` | Replace the Bot snapshot; setup creates the Chief placeholder and Agent Bot without a Chief turn |
| Insert Task | `task.created { task }` | Insert queued Task; timestamps/trace come from the envelope |
| Change Task, including result or typed failure | `task.state_changed { from, task }` | Validate the historical edge and replace the snapshot; a reported run start also appends this event when it starts the task |
| Insert Run | `run.created { run }` | Insert starting Run, attempt and fencing generation; never authentication material |
| Assign sandbox or workspace | `run.sandbox_assigned { run }` | Replace Run snapshot even if state remains starting |
| Start, suspend, lose or end Run | `run.started`, `run.suspended`, `run.lost`, `run.ended` | Replace Run snapshot; `run.ended.end` distinguishes a result from a typed failure; a loss ends that attempt |
| Increase Run usage | `run.usage { turn_id, delta, run }` | Apply each backend turn delta once and verify it equals the new cumulative snapshot |
| Record Model Gateway request and final call row | `run.model_called { request_id, capability, model, received_at }`, `run.model_returned { request_id, usage }` | The latter recreates `model_calls`; the former anchors the first call even when a response never finishes |
| Insert Artifact | `artifact.stored { artifact }` | Recreate metadata including hash/storage reference; the file is committed before its row and event |
| Refresh last heartbeat | No event, explicitly per design 6.2 | Operational liveness only; initialize from the run creation time and refresh from accepted reports, never treat replayed liveness as current |

The heartbeat is the design's explicit exception to complete row replay, not an excuse to omit state or usage events.
Queue leases, acknowledgements and migration bookkeeping are operational records, not domain rows; follow-up jobs are durable in the same transaction and do not need a second domain-event copy.
Bot updates carry a full snapshot, including permission profile and volume reference.
Phase 1 has no general Crew-update operation, durable approvals, memory, peers or workflow execution, so their row contracts are deferred.

## Tool calls and latency anchors

The Tool Gateway records `run.tool_called` durably before forwarding, using its own generated `call_id`, registered tool name and registered outward classification.
It records `run.tool_returned` after the answer, including `ok`, effect certainty, optional result artifact reference and safe error class.
It never copies arbitrary arguments, results, authentication headers, login data or diagnostics into either record.
`effect: confirmed` means an outward action was acknowledged, `none` means no outward effect occurred, and `unknown` means it may have occurred even if `ok` is false.
A call with no return or a return with unknown effect remains unconfirmed and blocks blind automatic replay.
An ordinary failed HTTP response is not by itself proof that an outward effect did not occur.
A denied or cancelled call that was never forwarded has `forwarded_at: null` and effect none.

`received_at` is captured by the Tool Gateway when the call arrives.
`forwarded_at` is captured immediately before dispatch and retained in the return record; `returned_at` is captured when it settles.
For an allowed call, tool overhead is forwarded minus received, including its durable pre-forward write and permission check.
Persisted timestamps permit timeline reconstruction; same-process monotonic durations are the authoritative benchmark when available.
An unfinished call has no completed overhead sample; do not substitute the Event commit time or count an approval hold as allowed-call overhead.
`run.model_called.received_at` is captured by the Model Gateway at request arrival, so hand-off time starts at the task-ready event commit and ends at the first request's arrival, not at its later event commit.
Do not buffer gateway responses waiting for a model-returned event.
Future wake, continue, workflow and peer timings need their later-phase events.

Backend `tool_call`, `tool_result` and `approval_request` are adapter observations, not authoritative Tool Gateway records.
In Phase 1, the Task Service consumes their report sequence numbers but appends no duplicate tool events, and refuses approval requests.
Only the Tool Gateway knows whether a call was forwarded and whether its result returned.

## Usage accounting

`ModelUsage` categories are disjoint: input is uncached input, output is generated output, cache read is reused input, and cache write is new cached input.
`tokens` is the sum of those four categories over every model used in that delta.
A null cache-write count denotes unknown and contributes no known tokens; the total is then incomplete and cannot satisfy usage-equality acceptance until that gap is resolved.
It must never be silently treated as a measured zero.
A model name is a safe vendor model identifier, never account metadata; use `unknown` if absent rather than dropping that usage.
`models` groups each distinct model once per delta and includes auxiliary models, not just the configured model.

Claude Code maps each `result.modelUsage` entry's `inputTokens`, `outputTokens`, `cacheReadInputTokens` and `cacheCreationInputTokens` directly to the four categories.
Do not also add the enclosing aggregate `usage`, which would count the same work twice.
The sanitized fixture sample has only flattened numeric totals; the trial's actual all-model reconciliation is the evidence for the richer contract.

Codex maps `input_tokens - cached_input_tokens` to uncached input, `cached_input_tokens` to cache read and `output_tokens` to output.
Reject a cached count exceeding input as a protocol error.
For the sample's input 22, cached 4 and output 6, the known total is 28, not 32.
No cache-write count or per-model label is emitted there: retain null for cache writes and attribute the configured model only when corroborated by the gateway; otherwise retain unknown.
This is an incomplete comparison until the live gate establishes all model calls and cache-write semantics.

Usage events are per-turn deltas, tagged with a stable `turn_id`, not successive cumulative snapshots.
If a vendor reports cumulative session counts, subtract the last persisted counters with the same session/model and refuse unexplained decreases.
Resume must not emit earlier usage again as new work.
The report idempotency key handles retransmission, while `(run_id, turn_id)` additionally prevents a new sequence number from counting the same turn twice.
Gateway usage is a separate per-request ledger, grouped by run and model for comparison; it never increments backend totals a second time.
Subscription `cost` is always null, not an estimated per-call plan price.
A numeric nonnegative cost is reserved for a backend that actually reports it with a known common currency; Phase 1 does not use it.

## Capabilities and backend inputs

`describe()` declares the mechanism actually selected by the adapter.
A missing required capability refuses the run; it does not silently switch backend, credentials, permission mode or network policy.
The method signatures remain those in design 6.3, and unsupported methods refuse rather than pretending success.

| Capability | Claude Code fixture profile | Codex fixture profile | Phase 1 implication |
| --- | --- | --- | --- |
| resume | true on the same bot volume | true on the same bot volume | Evidence remains subject to the live session-layout gate |
| interrupt | false | false | SIGKILL proves loss, not graceful interruption; use stop/loss handling until separately proven |
| approvals | gateway; callback also proven as a separate fixture configuration | gateway; no native callback event | Both have finite MCP holds; no Phase 1 durable approval support |
| usage | events | events, with incomplete cache/model attribution | Compare against the independent gateway ledger |
| messages | false | false | `send` returns refused; it must not spawn a fresh run and call that delivery |

`approvals` is one of callback, gateway or none; it describes the chosen mode, not a claim that the CLI supports every mode.
The Claude Code trial normally times out an MCP call after 120 seconds and observed its 1000 ms probe cancellation after 1519.42 ms.
Codex holds were bounded by a 120-second tool timeout and a 60-second trial driver.
Long waits require a durable wait and resume rather than an indefinitely open callback.

`RunSpec` carries Crew/Bot/Task/Run identity, attempt and nonsecret incarnation, selected backend/model, the exact task brief, bot-volume reference, workspace path, gateway URLs and a finite turn bound.
The Agent Runner verifies these identifiers agree with its authenticated run and that paths stay inside its own mounted volume.
The brief copies intent byte for byte, labels input artifacts as data, narrows authority, and contains no runtime credential.
Gateway authentication and the vendor login mount are private adapter setup, not fields to serialize into a model brief, Event or session reference.

`SessionRef` identifies the backend, bot, volume, opaque session id and relative transcript directory on that volume.
It contains no login directory, account identity, process id or authentication material.
A resume checks the same bot/volume/backend boundary, supplies a fresh current `RunSpec`, and leaves login refresh entirely to the CLI.
`InboxMessage.id` is the stable delivery key and `source_event_seq` identifies its committed inbox entry; unknown delivery requires reconciliation rather than blind retry.

## Normalized stream mappings

### Claude Code 2.1.337

| CLI source | `RunEvent` | Authority and limits |
| --- | --- | --- |
| `system` with subtype `init` | `started { session_ref }` | Adapter constructs the private session reference; discard account/configuration fields |
| Other `system` metadata | None | Discard diagnostics and metadata |
| `assistant.message.content[]` text | `output { text }` | Only approved work output, never raw diagnostic or login contents |
| `assistant.message.content[]` tool_use | `tool_call { call_id, tool, outward }` | Correlate tool-use id privately; outward comes from the registered tool, not model text |
| `user.message.content[]` tool_result | `tool_result { call_id, ok }` | `ok` is the inverse of `is_error`; sanitized sample omits correlation, live fields must be confirmed |
| MCP permission callback | `approval_request { action }` | Callback/server evidence only, not inferred from a model's words; Phase 1 refuses it |
| Final `result.modelUsage` | `usage { turn_id, tokens, models, cost: null }` | All-model delta, once per turn |
| Successful final `result` | `turn_ended { turn_id }`, then `completed { result }` only for the terminal task turn | The Supervisor, not the CLI exit code, decides whether done checks pass |
| Error result or nonzero exit | `failed { error_class, retry_at }` | Classify safe structured fields, not raw stderr |
| SIGKILL or absent process | No fabricated CLI end | The Supervisor records loss and applies bounded recovery |

### Codex CLI 0.174.0, deferred backend

| CLI source | `RunEvent` | Authority and limits |
| --- | --- | --- |
| `thread.started` | `started { session_ref }` | Keep the thread reference privately |
| `turn.started` | None | Establish adapter turn correlation; not a completion |
| `item.completed` agent_message | `output { text }` | Approved work output only |
| `item.started` mcp_tool_call | `tool_call { call_id, tool, outward }` | Correlate item id privately; registered metadata determines outward |
| `item.completed` mcp_tool_call | `tool_result { call_id, ok }` | Completed status is successful; other statuses are not proof of no effect |
| `turn.completed.usage` | `usage`, then `turn_ended` | Inclusive input normalization described above; cache/model gaps remain explicit |
| `turn.failed`, top-level `error` | `failed { error_class, retry_at }` | Never forward raw error text |
| `item.completed` error or reasoning | None | Diagnostic/reasoning items have no task-output role; the sample's metadata diagnostic is not a terminal failure |
| Successful final task turn | `completed { result }` | Adapter checks the terminal run contract; Supervisor checks the task result |
| Native MCP approval | None supported | Use the registered Tool Gateway hold, not an invented JSON callback |

The sanitized samples intentionally discard arbitrary identifiers and model text.
An adapter must preserve safe opaque correlation before sanitizing payloads, without retaining credentials or personal metadata.
A successful turn can end without completing a task; do not infer a task outcome from arbitrary assistant text.

## Errors and task outcomes

Only process loss, a bounded tool timeout and fixture protocol/tool-conformance errors were exercised directly.
Plan limits, expired login, vendor rate limits and real provider error shapes below are reserved classifications, **provisional: confirm with live run**, not claimed observations.
`retry_at` is a safe structured reset time or null; never copy a vendor diagnostic to discover it later.

| `ErrorClass` | Task handling under design 5.2 |
| --- | --- |
| plan_limit | waiting on quota if a verified reset is available; exhausted/expired wait becomes failed with outcome expired |
| login_expired | waiting on owner_input with a safe sign-in request; expired wait becomes failed/expired |
| rate_limit | bounded retry or waiting on quota/timer; exhausted retries become failed/provider_error |
| provider_error | bounded retry, then failed/provider_error |
| malformed_request | failed/provider_error; correct the adapter/request before a new task |
| interrupted | owner cancellation becomes canceled; an actual unrecoverable turn interruption becomes failed/interrupted |
| process_lost | first reconcile sandbox state; unknown never means dead; confirmed loss permits bounded safe resume, then failed/stalled if it cannot recover |
| permission_denied | queued work may be rejected; an active task becomes failed/denied |
| budget_exceeded | waiting on budget when top-up is possible; otherwise failed/budget |
| checks_failed | failed/checks_failed; a CLI success cannot override the Supervisor's checks |
| unsupported_capability | reject queued work; a run already started ends failed/provider_error |
| protocol_error | fail closed and classify failed/provider_error; never forward malformed output as trusted work |
| unknown | reconcile facts, then bounded handling; unresolved failure becomes failed/stalled |

A failed run does not automatically fail its Task: the Supervisor may establish a permitted wait or a bounded retry first.
The same error class twice ends automatic recovery, and an unconfirmed outward call requires judgement before replay, per design 7.2.
No raw messages, login state, headers or stack traces are embedded in these classes.

## Run report and idempotency

The internal endpoint authenticates the run token before accepting this body.
`incarnation` is a nonsecret fencing generation, not the bearer credential used to authorize gateways; examples contain only the synthetic `inc_fixture`.
The authenticated route determines Crew/Task/Run identity, actor and trace; a report cannot supply those or choose commit time/sequence.
The incarnation must equal the Run row's current generation before any heartbeat, event or job write.
A stale generation changes nothing and receives 409; an ended run rejects new work with 410.
An exact retransmission of an already accepted terminal batch is acknowledged from its dedupe records without reopening or changing the ended run, as P1-03's repeated-full-report acceptance requires.

Each `local_seq` is a positive per-run, per-incarnation counter starting at 1, assigned before buffering and reused verbatim on retry.
The idempotency key is `<run_id>:<incarnation>:<local_seq>`.
It is distinct from the database's positive, gap-free per-Crew Event `seq`.
The Agent Runner sends increasing sequences; the Task Service rejects duplicate sequence numbers within one batch, conflicting reuse with different content, or a gap beyond the accepted contiguous prefix.
It accepts an exact duplicate prefix followed by new consecutive events, so a lost HTTP acknowledgement is safe.
The sequence advances even for normalized observations that append no domain event.
These ordering/content comparisons require Task Service storage checks; JSON Schema validates only each sequence number's shape.

A batch validates and commits atomically; a malformed or conflicting item leaves no partial row, event, heartbeat or job change.
An empty `events` array is a heartbeat and only updates liveness, after the same authentication, current-generation and ended-run checks.
The Agent Runner must persist or retain its current session's counter/buffer across a server outage; a replacement attempt receives a new fencing generation and counter.
Authentication headers and the original request body are never written wholesale to the Event table.

| Normalized report | Phase 1 committed records |
| --- | --- |
| started | `run.started`, plus `task.state_changed` if the task starts |
| output | `run.output` |
| usage | `run.usage`, incrementing backend usage once |
| completed or failed | `run.ended`, enqueue one `run.finish`; task completion/failure is a separate Supervisor transition |
| tool_call, tool_result, turn_ended | Consume sequence only; authoritative tool records come from the Tool Gateway |
| approval_request | Refuse the batch in Phase 1 |

Compile schemas once per process and validate batches in memory.
Use commit signals rather than a validation poll or another CLI invocation; buffer only as needed for transport and flush terminal events promptly.
The report format imposes no batching delay on allowed tool forwarding, streamed model responses or future owner-message wakes.
