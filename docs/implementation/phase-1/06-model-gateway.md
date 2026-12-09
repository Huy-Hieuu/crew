# P1-06 - Model Gateway, pass-through lane

Phase: 1.
Wave: 2.
Depends on: P1-01.
Can run in parallel with: P1-02, P1-05, P1-07, P1-08.

## Goal

Build the Model Gateway in its first form, the pass-through lane: it passes the CLI's model calls to the vendor unchanged, with the owner's login untouched, streams the answer back without delay, and writes one call record per call.
Its own count is the reference for Phase 1 acceptance criterion 4.
The routed lane comes in Phase 4, so the package is laid out with one folder per lane and nothing here may block adding the second one.

## Read first

- [Plan, Phase 1](../../plan.md#phase-1---one-task-end-to-end), acceptance criteria 4, 5 and 7.
- [Design 4.2](../../design.md#42-core-parts-and-front-ends) (core part 6), [6.11 The Model Gateway](../../design.md#611-the-model-gateway), [9.2 Credential isolation](../../design.md#92-credential-isolation) and [9.6 Budgets](../../design.md#96-budgets) (budgets come in Phase 4; nothing here may block adding them).
- [Decision 0016](../../decisions/0016-model-gateway.md), which keeps the subscription rules of [decision 0011](../../decisions/0011-model-payment.md).
- `docs/trials/backend-claude-code.md`: how the CLI reaches the gateway, how the run is identified, which usage fields exist, and which side calls the CLI makes.
- `packages/contracts` and `packages/run-token` (P1-01).

## Create

```text
packages/model-gateway/package.json                 @crew/model-gateway
packages/model-gateway/src/index.ts
packages/model-gateway/src/gateway.ts               createModelGateway()
packages/model-gateway/src/pass-through/forward.ts  the pass-through lane
packages/model-gateway/src/pass-through/usage.ts    usage from JSON bodies and from server-sent event streams
packages/model-gateway/src/*.test.ts
```

## Interfaces and data shapes

```ts
export function createModelGateway(opts: ModelGatewayOptions): { handler: (req: IncomingMessage, res: ServerResponse) => void }

export interface ModelGatewayOptions {
  upstreams: Record<string, { baseUrl: string; provider: string }>  // path prefix to vendor, for example { '/anthropic': { baseUrl: 'https://api.anthropic.com', provider: 'anthropic' } }
  tokenSecret: Uint8Array
  runHeader: string                    // the header that carries the run token, as the trial found
  sink: CallSink
  now?: () => number
}

export interface CallSink {
  record(row: {
    crew_id: string; run_id: string; started_at: number; ended_at: number
    capability: 'chat'; provider: string; model: string | null; status: number
    input_tokens: number; output_tokens: number; cache_read_tokens: number; cache_write_tokens: number
    cost_usd: null; cache_hit: false; offered_tools: string[]
  }): void
}
```

The row matches `$defs/model_call` of the contract drafts; on the pass-through lane `capability` is always `chat`, `cost_usd` is always null and `cache_hit` is always false.

Rules:

- The run token is checked with `aud: 'model'` before anything is sent upstream; a missing or bad token is answered with 401 and nothing reaches the vendor.
- The run token header is removed before forwarding.
  Every other request header, including `authorization`, `x-api-key` and cookies, is forwarded unchanged, except hop-by-hop headers.
- The request body is forwarded as it arrives; the gateway reads only the `model` and the names in `tools` from it, as a copy.
- The response is streamed to the client byte for byte as it arrives.
  Usage is parsed from a copy of the stream (`message_start` and `message_delta` events) or from a JSON body, and recorded when the response ends.
- Upstream connections are kept alive and reused, so a run's second call does not pay for a new TLS handshake.
- No header value, request body or response body is logged or stored.
  Logs carry the run id, the path, the status, the model and the timings.
- Errors from the vendor are passed to the CLI unchanged, so the backend sees the vendor's own error class.
- The pass-through lane never chooses a model or a provider and never adds a credential.
- `started_at` is the time the request arrived; P1-12 uses the first one of a run for the hand-off time.

## Steps

1. Write the usage parser with tests from recorded examples (the trial's event sample, or fixtures written to match the vendor's documented format).
2. Write the gateway as a plain Node HTTP handler using `fetch` or `http.request` with streaming bodies and a keep-alive agent.
3. Write the tests below against a local fake upstream.

## Acceptance

Vitest tests in `packages/model-gateway/src/`, all passing:

1. `auth.test.ts`: no token, a bad signature, an expired token and a token for `aud: 'sandbox'` each give 401, and the fake upstream receives nothing.
2. `passthrough.test.ts`: the upstream receives the same method, path, body and `authorization` header, and does not receive the run token header.
3. `streaming.test.ts`: when the fake upstream sends the first event and waits 500 ms before the rest, the client receives the first event before the rest is sent.
4. `usage.test.ts`: a streamed answer and a JSON answer each record the right four token counts, the provider, the model and the offered tool names; an upstream error records its status and zero tokens.
5. `logging.test.ts`: with a recording logger, no log line contains the authorization value, the request body or the response body.
6. `overhead.test.ts`: over 200 small requests on loopback, the time added by the gateway to the first byte is reported as p50 and p95, and p95 stays under 5 ms.
   The pull request states the measured p95 next to the 2 ms target of design 6.11.

`npm run check` passes.

## Out of scope

- The routed lane: API keys, routes, fallbacks, caches and hedging (Phase 4).
- Budgets and refusing calls over a budget (Phase 4).
- The Codex upstream (Phase 7).
- Starting an HTTP listener: P1-12 mounts the handler.

## Deliverable

One pull request titled `P1-06: Model Gateway, pass-through lane`.
