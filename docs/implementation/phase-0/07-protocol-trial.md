# P0-07 - Protocol trial

Phase: 0.
Wave: 2.
Depends on: P0-01.
Can run in parallel with: P0-02, P0-03.

## Goal

Prove that two processes can talk A2A 1.0 with the official A2A JavaScript SDK in the way Crew needs: an Agent Card, `SendMessage` that returns at once, `GetTask` polling, one artifact, a signed token check, and a repeated `messageId` that returns the same task.
Find every call the SDK lacks.

## Read first

- [Plan, Phase 0](../../plan.md#phase-0---prove-the-risky-assumptions): the protocol trial, and the fallback in acceptance criterion 2.
- [Design 3.8 Crew-to-Crew protocol](../../design.md#38-crew-to-crew-protocol), [3.9 Identity and trust](../../design.md#39-identity-and-trust-between-crews) and [6.8 The A2A mapping](../../design.md#68-the-a2a-mapping).
- [Design 7.3 Crew-to-Crew delegation](../../design.md#73-crew-to-crew-delegation).
- [Decision 0008](../../decisions/0008-crew-to-crew-protocol.md) and [decision 0009](../../decisions/0009-identity-and-trust.md).
- The [A2A specification](https://github.com/a2aproject/A2A/blob/main/docs/specification.md), [a2a.proto](https://github.com/a2aproject/A2A/blob/main/specification/a2a.proto) and the official JavaScript SDK's own documentation.

## Create

```text
trials/a2a/package.json         @crew-trial/a2a, script: trial
trials/a2a/src/keys.ts          Ed25519 key pairs for two Crews, generated at start
trials/a2a/src/token.ts         sign and check the short-lived caller token
trials/a2a/src/server.ts        Crew B: the A2A server
trials/a2a/src/client.ts        Crew A: the A2A client with polling
trials/a2a/src/trial.ts         starts both as separate processes and runs the checks
docs/trials/a2a.md              the note
```

## Interfaces and data shapes

The caller token, in the style of [RFC 7523](https://datatracker.ietf.org/doc/html/rfc7523): a JWT signed with the caller's Ed25519 key (`alg: EdDSA`), with claims `iss` (the caller's Crew id), `aud` (the receiver's Agent Card URL), `iat`, `exp` (at most 60 seconds after `iat`) and `jti` (random, single use).
Use the `jose` package.
The receiver checks the signature against the caller's pinned public key, the audience, the expiry and that the `jti` was not seen before.

Crew B's server:

- Serves its Agent Card at `/.well-known/agent-card.json` with one skill, `summarize`.
- Requires the token on every call except the Agent Card, and the `A2A-Version: 1.0` header.
- On `SendMessage` with the immediate-return option, creates a task in `TASK_STATE_SUBMITTED` and returns it at once.
  A background step moves it to `TASK_STATE_WORKING` and then `TASK_STATE_COMPLETED` with one text artifact after a short delay.
- Keeps a map from `messageId` to task id, so the same `messageId` returns the same task and creates nothing.

Crew A's client:

- Fetches the Agent Card, sends a message with a new `messageId`, then polls `GetTask` with backoff: first poll soon, then doubling, with a low cap.
  Record the values used.

## Steps

1. Install the newest official A2A JavaScript SDK release and find which protocol version it implements.
   If it does not implement 1.0, or lacks a call or field Crew needs, implement that call directly on the JSON-RPC binding, as the plan's fallback says, and list each gap in the note.
2. Build the token sign and check, with unit tests for: a valid token, a wrong key, a wrong audience, an expired token and a reused `jti`.
3. Build the server and the client as two processes on two ports.
4. Write the trial script with one check per line, below.
5. Measure the peer delay: from the moment Crew B's task becomes terminal to the moment Crew A's client sees it.
   Report median and maximum over 20 tasks with the backoff you chose.
6. Write the note.

## Acceptance

`npm run trial -w trials/a2a` prints `PASS` or `FAIL` for each check and `RESULT: PASS` or `RESULT: FAIL`:

1. Crew A reads Crew B's Agent Card, and the card lists the skill.
2. `SendMessage` returns a task in `TASK_STATE_SUBMITTED` before the work is done.
3. Polling `GetTask` reaches `TASK_STATE_COMPLETED`, and the client receives the artifact.
4. A second `SendMessage` with the same `messageId` returns the same task id, and Crew B holds one task.
5. A call without a token, with a token signed by an unknown key, with a wrong audience, with an expired token, or with a reused `jti`, is refused, and each refusal is logged by Crew B.
6. A call without `A2A-Version: 1.0` is refused or handled as the specification says; the note records which.

The note records the SDK name and version, the protocol version it implements, every gap and how it was worked around, the backoff values and the peer delay.
`npm run check` passes.

## Out of scope

- Pairing with an invite, grants, the guest profile and the outbound filter (Phase 6).
- Streaming and push notifications.
- Any product code.

## Deliverable

One pull request titled `P0-07: Protocol trial` with the trial and `docs/trials/a2a.md`.
