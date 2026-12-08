# A2A protocol trial

## Verdict

PASS on 2026-12-08 with Node.js 26.14.0 and npm 11.17.0.
Two separate processes communicated over two dynamically allocated loopback ports.
Crew B served A2A JSON-RPC, and Crew A exposed a trial control listener while making outgoing A2A calls.
No Docker, model endpoint or owner sign-in was needed.
All code is disposable Phase 0 material under `trials/a2a/`.

## SDK and protocol

The newest npm release checked on 2026-12-08 was the official [`@a2a-js/sdk` 1.3.0](https://www.npmjs.com/package/@a2a-js/sdk/v/1.3.0).
Its [documentation](https://github.com/a2aproject/a2a-js#compatibility) declares A2A protocol 1.0 support, implementing specification v1.0.0, with optional 0.3 compatibility.
The trial advertises `protocolVersion: "1.0"` and uses the [1.0.1 specification](https://github.com/a2aproject/A2A/blob/v1.0.1/docs/specification.md) and [protobuf definitions](https://github.com/a2aproject/A2A/blob/v1.0.1/specification/a2a.proto) for wire behavior.
Patch specification versions do not change the `A2A-Version: 1.0` service parameter.

No required call or field was missing.
The SDK provided Agent Card discovery and serialization, `SendMessage`, `configuration.returnImmediately`, `GetTask`, state and artifact codecs, the background lifecycle, and version validation.
`ClientFactory` and `JsonRpcTransportFactory` drive Crew A; `DefaultRequestHandler`, `InMemoryTaskStore`, and `JsonRpcTransportHandler` drive Crew B on Node's HTTP server.
The SDK uses numeric task states and discriminated part unions internally, then serializes the standard `TASK_STATE_*` names and text parts on the wire.
The trial uses those codecs rather than serializing internal objects directly.
A2A field names retain the protocol's camelCase spelling; Crew token and measurement metadata use snake_case.

There were no SDK gaps requiring the plan's direct JSON-RPC fallback.
Crew supplies pinned-key token checks, refusal logging, the `messageId` map, and polling backoff because those are application responsibilities.
The map reserves an in-flight send before awaiting it, so duplicate messages share one creation and later retrieve the current task.
Raw JSON-RPC requests are used only for negative probes, including the missing-version request, since the SDK client always injects its negotiated version.

## Authentication and version handling

Two Ed25519 key pairs are generated at trial start with `jose` 6.3.1.
Crew A signs a fresh EdDSA JWT for every normal call, with `iss`, `aud`, `iat`, `exp` and a random `jti`.
Crew B pins Crew A's public key and requires the exact Agent Card URL as the audience, the expected issuer, an unexpired token with at most 60 seconds of lifetime, and a previously unseen token id.
Keys travel through local process IPC and are never written to disk or logs.
Crew B's signing pair is generated for the second identity but is not needed for this one-way exchange.

The public Agent Card needs no token.
All calls to the A2A endpoint need one, including duplicate sends and polling.
The receiver prints a structured refusal reason without token or key material.
The trial checks HTTP 401 and receiver log entries separately for missing authorization, an unknown signing key, a wrong audience, an expired token, and a reused `jti`.
A valid token is accepted once before the replay probe.
Unit tests cover those token cases, concurrent replay, excessive token lifetime, and a future issue time.

An absent `A2A-Version` header is interpreted as 0.3, as specified in section 3.6.2.
This endpoint advertises only 1.0, so the SDK's version validator returns `VersionNotSupportedError`, JSON-RPC code `-32009`, over HTTP 400.
The receiver logs `version_not_supported`.
Optional SDK legacy compatibility is not enabled.

## Polling and peer delay

Polling waits 10 ms before the first `GetTask`, then 20, 40, 80 and 100 ms, keeping the cap at 100 ms.
Each poll has a fresh token, and each task has a five-second polling deadline.
The receiver transitions from submitted to working after 25 ms, then completes after another 150 to 298 ms, varying the completion phase relative to the polling schedule.
It returns exactly one text artifact.

The measurement is the same-host wall-clock difference between Crew B saving its first completed state and Crew A receiving the completed `GetTask` response.
Crew B records `terminal_at_ms` in task metadata when saving the terminal state.
Crew A records its observation immediately after the SDK resolves `GetTask`.
Twenty new tasks are measured after the initial acceptance task; the duplicate send creates no extra task.
This is a local polling measurement, not an internet latency target or a throughput result.

The recorded run measured a median peer delay of 68 ms and a maximum of 107 ms across 20 tasks.

## Reproduction and output

Run `npm run trial -w trials/a2a` from the repository root.
The protocol trial is also exercised by Vitest during `npm run check`.

```text
> trial
> node src/trial.ts

PASS Agent Card lists summarize
PASS SendMessage returns TASK_STATE_SUBMITTED before completion
PASS GetTask polling reaches TASK_STATE_COMPLETED with one text artifact
PASS Repeated messageId returns the same task and Crew B holds one task
PASS Missing, unknown-key, wrong-audience, expired and reused tokens are refused and logged
PASS Missing A2A-Version is refused as unsupported 0.3
PASS Peer delay measured over 20 tasks with 10, 20, 40, 80, 100 ms capped backoff
PEER_DELAY tasks=20 median_ms=68 maximum_ms=107 backoff_ms=10,20,40,80,100 cap_ms=100
RESULT: PASS
```

`npm run check` passed formatting, lint, type checking and all 13 tests across three test files.
`npm run check:boundaries` passed.
The results support the polling and pinned-key approach in decisions 0008 and 0009 for this local protocol trial.
Pairing, grants, outbound filtering, streaming, push notifications and production persistence remain outside its scope.
