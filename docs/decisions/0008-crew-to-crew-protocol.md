# 0008 - Crew-to-Crew protocol: A2A 1.0

Status: Accepted

## Context

Crews discover each other, communicate and delegate tasks to each other.
The vision asks for a standardized agent communication protocol.
Delegated work can run for a long time, and a self-hosted Crew may not be reachable from the internet.

[A2A](https://github.com/a2aproject/A2A) is an open project under the Linux Foundation, at stable release 1.0.1 when this was written, with SDKs for Python, Go, JavaScript, Java, .NET and Rust.
It is built for long work: `SendMessage` can return immediately with a task, and the caller then polls `GetTask`, subscribes to a stream, or registers a push notification.
It leaves authorization, trust and duplicate detection to the implementation.

## Options

| Option | For | Against |
| --- | --- | --- |
| A2A 1.0 | The standard for this exact job, with a task lifecycle built for long work and SDKs in six languages. Any A2A agent can become a peer later, not only another Crew. | A young standard with a 1.1 release candidate in progress. It defines no authorization and no trust model. |
| A custom REST API between Crews | Full control and less to learn. | Nobody else speaks it. The vision asks for a standard. |
| Expose a Crew as an MCP server with a "delegate" tool | Reuses the tool protocol. | MCP is positioned as agent-to-tool. Its task support is an extension, and it has no agent discovery. |

## Decision

A2A 1.0 is the only protocol between Crews, and it is kept inside the Crew Gateway.
A Crew publishes exactly one A2A agent: the Chief's public face.
Peers never address a bot directly.
An A2A task maps one-to-one onto a Crew Task whose origin is the peer ([design, section 6.8](../design.md#68-the-a2a-mapping)).
The MVP uses `SendMessage` with immediate return and then polls `GetTask` with backoff.

## Consequences

- There is no second lifecycle for work that comes from a peer.
- Crew must add what A2A leaves out: authorization, trust ([decision 0009](0009-identity-and-trust.md)) and duplicate detection through the `messageId`.
- A self-hosted Crew that cannot be reached from the internet can still delegate out and collect results, because results are polled.
- The protocol version is pinned, and a move to A2A 1.1 touches the Crew Gateway only.
- Results arrive with polling delay.

## Revisit when

- A2A 1.1 becomes final.
- Polling delay or load becomes a measured problem.
  The next steps are streaming and push notifications.
- The official SDK lacks a needed call in the chosen language.
  The Crew Gateway then implements that call directly on the JSON-RPC binding.

## Phase 0 result

Confirmed by the [A2A trial](../trials/a2a.md): the official SDK covered every needed call, so no direct JSON-RPC fallback is needed.
See the [Phase 0 exit note](../trials/phase-0-exit.md).
