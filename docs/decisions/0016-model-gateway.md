# 0016 - Model Gateway: one thin gateway for every model-like call

Status: Accepted

Supersedes: [0011](0011-model-payment.md).

## Context

Crew calls more than chat models.
The Chief and Agent Bots call large models through the vendors' CLIs.
Server code needs small decision models: a router that picks a model, a reviewer that checks a `statement` in `done_when`, a classifier that picks a path.
Research bots need web search, memory may later need embeddings, and speech or image models may follow.
Before this record, only the first kind had a gateway (the LLM Gateway), and API keys were allowed only for decision models ([decision 0011](0011-model-payment.md)).
Each new kind of call would have grown its own client, its own keys, its own retries and its own usage records.

The owner's first priority for the runtime is latency ([design, section 4.4](../design.md#44-latency)).
A gateway sits on every model call, so its own overhead, its connection handling and its choice of provider show up in every task.

What [decision 0011](0011-model-payment.md) established still holds and is carried into this record:

- The Chief and every Agent Bot run on Claude Code or the Codex CLI in headless mode, signed in with the owner's own subscription.
- The owner signs in through the vendor's own flow, and Crew never reads, copies, stores or relays a subscription login.
  Anthropic's terms do not allow a product to route requests through plan logins or to store or relay them ([legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)).
- Each login lives in a login directory outside the database and every bot volume, mounted only into the sandbox that runs the CLI, and the CLI runs with its built-in tools off.
- A Crew runs with no API key at all.
- Budgets for subscription use count tokens, and the plan's own limit is a reason to wait on `quota`, not a failure.

Facts about the reuse options, as published when this record was written:

| Option | Runtime and licence | Published overhead | Budgets and state | Search | Notes |
| --- | --- | --- | --- | --- | --- |
| [LiteLLM proxy](https://docs.litellm.ai/docs/benchmarks) | Python, MIT core | p50 2 ms, p95 8 ms, p99 13 ms at 1,170 requests per second on 4 instances; p99 651 ms at 200 requests per second on one 4-worker pod | Postgres and Redis for keys and budgets ([users](https://docs.litellm.ai/docs/proxy/users)) | `/v1/search` across about 20 providers, random load balancing only ([search](https://docs.litellm.ai/docs/search)) | Two supply-chain compromises in 2026; one dumped the credentials table ([JFrog](https://research.jfrog.com/post/litellm-hijacked-again)) |
| [Portkey gateway](https://github.com/Portkey-AI/gateway) | TypeScript, MIT | 2.1 ms p50, 5.3 ms p99 without features ([ai-gateway-bench](https://github.com/BerriAI/ai-gateway-bench)); 8.86 / 27.22 ms at 1,030 requests per second ([ENTERPILOT](https://github.com/ENTERPILOT/ai-gateway-reproducible-benchmark)) | Fallbacks and retries in open source; budgets, keys and logs are in the paid product | No search endpoint found | Acquired by Palo Alto Networks in 2026 ([timeline](https://infro.io/blog/who-owns-your-ai-gateway-2026)) |
| [Bifrost](https://github.com/maximhq/bifrost) | Go, Apache-2.0 | Vendor: 11 µs at 5,000 requests per second, excluding marshalling ([benchmarks](https://www.getmaxim.ai/docs/bifrost/overview/benchmarks)); independent: 1.2 ms p50, 4.2 ms p99 with all features ([ai-gateway-bench](https://github.com/BerriAI/ai-gateway-bench)) | Budgets and rate limits are per node in open source; shared counters need the paid cluster mode ([cluster](https://docs.getbifrost.ai/deployment-guides/config-json/cluster)) | No search endpoint found | A second process in a second language |
| [OpenRouter](https://openrouter.ai/pricing) | Hosted | Adds about 61 ms p50 to time to first token over a direct Anthropic call ([ai-gateway-bench](https://github.com/BerriAI/ai-gateway-bench)) | Per-key caps on its side | Web plugin and search engines ([web search](https://openrouter.ai/docs/guides/features/plugins/web-search)) | 5.5 percent fee on credits; the owner's traffic passes a third party |
| [Envoy AI Gateway](https://aigateway.envoyproxy.io/release-notes/v1.0), now Agent Router | Go on Envoy, Apache-2.0, Kubernetes only | None published | Token rate limits, no money budgets documented | No | Built for a platform team, not a self-hosted single owner |
| A thin gateway of Crew's own, in TypeScript, using [`@earendil-works/pi-ai`](https://github.com/earendil-works/pi/tree/main/packages/ai) (MIT) for the chat wire APIs | Node, in the Crew server process | To be measured; the Phase 1 brief already requires p95 under 5 ms on loopback | Crew's own budget ledger in the Task Service, which must already fail closed ([design, section 9.6](../design.md#96-budgets)) | A small adapter per search provider | One more module to maintain |

Two facts decide the choice.
First, none of the products is built to pass a vendor CLI's subscription traffic through unchanged while it counts usage and checks a budget, which is half of Crew's traffic.
Second, each product that offers shared budgets keeps them in its own database or its paid tier, and Crew already has one budget ledger that the design requires to fail closed.
A second ledger in another store would be a second source of truth on the hot path.

## Options

| Option | For | Against |
| --- | --- | --- |
| Adopt LiteLLM as the gateway | The widest provider and search coverage. | A Python hot path with published p99 in the hundreds of milliseconds at moderate load on one pod; a second database for budgets; a recent record of compromised releases that exposed stored keys. |
| Adopt Bifrost as a sidecar | The lowest published overhead. | Budgets not shared between replicas without the paid tier, no search endpoint, a second language against [decision 0012](0012-language.md), and still a separate ledger. |
| Adopt Portkey's open-source gateway | TypeScript, low overhead, good fallback logic. | Budgets, keys and logs are outside the open-source build, no search, and the owner changed in 2026. |
| Use OpenRouter for everything | Nothing to run. | About 61 ms more to the first token, a fee, and every prompt passes a third party. |
| A thin gateway of Crew's own, with Pi's provider layer for the wire APIs | No extra hop, no second store, one budget ledger, TypeScript, and a pass-through lane for subscription CLIs. Pi's `pi-ai` already unifies about forty providers on ten wire APIs with streaming, abort and usage. | Crew maintains the router, the budget leases and the search and embedding adapters. |

## Decision

The LLM Gateway is replaced by the Model Gateway: one thin gateway, written in TypeScript, for every model-like call.

### Two lanes

1. The pass-through lane carries a vendor CLI's own traffic.
   It checks the run token, checks the budget, forwards the request byte for byte with the subscription login untouched, streams the answer back as it arrives and counts usage from a copy.
   It never chooses the model or the provider, because the CLI and its login decide those.
2. The routed lane serves every call that Crew itself makes with an owner's API key: chat with an API model, decision models, web search, embeddings, and later speech and images.
   It picks a provider by the routing policy below and adds the key itself.

API keys are allowed for any capability, not only decision models, but only as Credentials held by the Model Gateway.
A Crew still runs with no API key: a routed capability with no configured provider is refused with a typed error.

### One request API

The routed lane speaks the OpenAI-compatible API where one exists, and one typed envelope for the rest.

```json
{
  "capability": "chat",
  "model": "chat.fast",
  "input": { "messages": [{ "role": "user", "content": "Summarize this page" }], "max_tokens": 400 },
  "stream": true,
  "route": { "max_latency_ms": 1500, "max_cost_usd": 0.01, "region": "eu" },
  "cache": "auto",
  "idempotency_key": "run_3:turn_4:call_1"
}
```

- `POST /v1/calls` takes the envelope for every capability: `chat`, `decision`, `search`, `embed`, and later `speech` and `image`.
- `POST /v1/chat/completions` and `POST /v1/embeddings` are OpenAI-compatible aliases for `chat` and `embed`.
- `model` is either a route alias, such as `chat.fast`, `decide.small` or `search.web`, or a concrete `provider/model`.
- A `decision` call takes a question, a fixed list of options and context, and returns one option with a confidence; it is never streamed and never has tools.
- A `search` call takes a query and returns ranked results, each with its URL and the time it was fetched.
- Every response carries a call id and the route taken.

### Routes are data

Providers, models, prices, regions and aliases are plain data in one route file per Crew, in the style of Pi's `models.json`.
A provider entry names its wire API (`anthropic-messages`, `openai-completions`, `openai-responses`, `google-generative-ai` and the others `pi-ai` supports, or a search or embedding API), its base URL per region, its prices and the Credential it uses.
A package can add providers and route entries through the `providers` extension point ([decision 0015](0015-small-core-and-extensions.md)).
When the caller and the provider speak the same wire API, the body is forwarded with only the model name changed; otherwise `pi-ai` translates it.

### Routing policy

For each call, in memory and without a network call:

1. Resolve the alias to its ordered list of candidates.
2. Remove the candidates that are not allowed: a provider the owner did not grant, a region outside the owner's data rule, an open circuit, a context window that is too small.
3. Score the rest by the alias's objective: measured latency, price, or list order for quality.
   Latency is the gateway's own moving p50 and p95 per candidate.
4. Keep a conversation on the provider and key it used before, while that candidate is healthy, so the provider's prompt cache keeps hitting.
5. Reserve the call's worst-case cost from the budget lease, then send.
6. On a failure before the first byte (refused connection, 429, 5xx, or no first byte by the deadline) try the next candidate, up to three attempts inside one overall deadline.
   After the first byte has reached the caller, the call is never switched to another provider.

A decision model may choose the candidate for an `auto` alias, with a deadline of 150 ms after which the first rule-based choice is used.
No other route waits on a model.

### Latency design

- Connections: one keep-alive pool per provider origin, HTTP/2 where the provider offers it, opened and warmed at start, with Nagle's algorithm off.
- Streaming: chunks are written to the caller as they arrive; usage is parsed from a copy; nothing waits for a durable write.
- Hedging only where it is safe: `search`, `embed` and `decision` calls have no side effect and a small price, so a second candidate is started when the first has not answered by its own p95, and the loser is cancelled.
  Chat calls are not hedged, because a hedge pays for the input twice.
- Caching:
  - Prompts are kept byte-stable (a fixed role file, skills loaded on demand), and routed chat calls set Anthropic `cache_control` and the OpenAI `prompt_cache_key`, so the providers' prompt caches serve repeated prefixes at about a tenth of the input price ([Anthropic](https://docs.anthropic.com/en/docs/build-with-claude/prompt-caching), [OpenAI](https://developers.openai.com/api/docs/guides/prompt-caching)).
  - An exact-match response cache serves `embed`, `search` (with a short time to live) and `decision` calls with temperature zero, keyed per Crew and never shared between owners.
  - Chat responses are not cached, and there is no semantic cache.
- Regions: each provider entry carries regional base URLs, and the gateway uses the nearest region that the owner's data rule allows.
- Budget checks never touch the database on the hot path: each gateway worker holds a budget lease for each active Crew, a slice reserved from that Crew's budget in one Task Service transaction, and settles it when the slice is spent or its time runs out.

Initial targets, which Phase 1 and Phase 4 measure and then fix as test thresholds:

| Measure | Target |
| --- | --- |
| Gateway overhead, from arrival to the upstream request being written, with routing, the budget lease and the call record on | p50 at most 1 ms, p99 at most 5 ms |
| Time to first token added to a streamed call | p95 at most 2 ms |
| Exact-cache hit, end to end | p99 at most 2 ms |
| Next attempt after a failure is seen | at most 5 ms |
| `decision` call on a small hosted model, end to end | p50 at most 300 ms, p95 at most 800 ms |
| `search` call, end to end, with hedging | p50 at most 400 ms, p95 at most 1,000 ms |
| `chat.fast` time to first token, prompt under 8,000 tokens | p50 at most 600 ms, p95 at most 1,200 ms |

The provider-side numbers follow published measurements: a direct Haiku call has a p50 time to first token of 530 ms ([ai-gateway-bench](https://github.com/BerriAI/ai-gateway-bench)), and the median search latency is 139 ms for Perplexity Search and 249 ms for Exa instant, against 1.6 s for Tavily basic ([openbenchmarks](https://openbenchmarks.com/web-search/best-web-search-api-by-latency)).
A target for a provider-side number is a reason to change the route, not a promise the gateway can keep alone.

### Scalability

- Gateway workers are stateless: the route file, the budget leases, the circuit breakers and the latency estimates are in memory and can be rebuilt.
- More workers are added behind the same listener; each takes its own budget leases, so the sum of outstanding leases never exceeds what is left of a budget, without a shared cache server.
- Provider rate limits are split between workers and shrink on a 429, honouring its retry time.
- A circuit breaker per provider, model and region opens after 5 failures in a row or an error rate of half the last 20 calls within 30 seconds, and lets one probe through after 15 seconds.
- A Crew's concurrency cap and a bounded queue per provider keep one Crew from starving another; a full queue answers with a typed `rate_limit` and a retry time.

### Observability

- Every call has one record: call id, trace id, Crew, task and run, capability, alias and route version, each attempt (provider, model, region, status, error class, time to first byte, total time), hedged or not, cache hit or not, the four token counts, the cost in money for a keyed call, and the budget scope.
- The record is written after the call, in a batch, off the hot path; run-bound calls also produce the `run.model_called` and `run.model_returned` events.
- Latency histograms per alias and per candidate give p50, p95 and p99 of overhead, time to first token and total time, and are exported with the OpenTelemetry GenAI conventions.
- No header value, prompt or response is logged or stored.

### Credentials

- An owner's API key is a Credential row, stored encrypted, decrypted only into the Model Gateway's memory, and never placed in an event, a log, a sandbox or a model context.
- A sandbox holds a run token for the audience `model`; server code holds a service token.
- The pass-through lane never adds or reads a credential.

## Consequences

- One gateway, one ledger and one record format cover every model-like call, and the Tool Gateway calls the Model Gateway for its `web.search` tool, so search keys live in one place.
- The Tool Gateway still decides whether a bot may search; the Model Gateway decides how the search is served.
- Budgets count tokens for subscription use and money for keyed calls, at the Crew, goal, task and peer levels, and a budget that cannot be read refuses the call.
- A plain API backend for bots becomes possible later through the routed lane, for example one built on Pi's agent core, but it is not part of the MVP.
- The call record replaces the `llm_usage` row of the contract drafts, and the gateway's event actor becomes `model_gateway` ([contracts](../contracts/README.md)).
- Crew maintains the router, the budget leases and the search and embedding adapters, and depends on `pi-ai` for the chat wire APIs.

## Revisit when

- The measured overhead misses its target at the load of the Phase 8 baseline.
  Bifrost behind the same request API is the first alternative.
- The number of providers an owner needs outgrows what `pi-ai` and the small adapters cover.
- A vendor changes its terms or billing so that unattended subscription use is not allowed or not practical.
- A hosted service for other people becomes a target, which needs API keys or an agreement with the vendor for every model call.

## Phase 0 result

The pass-through lane is confirmed against a local model fixture: the trial gateway forwarded both CLIs' calls with the credential unchanged and counted their usage ([harness](../trials/backend-harness.md), [Claude Code](../trials/backend-claude-code.md), [Codex](../trials/backend-codex.md)).
The subscription checks were not run and wait on the owner's sign-in; see the [Phase 0 exit note](../trials/phase-0-exit.md#owner-decisions).
