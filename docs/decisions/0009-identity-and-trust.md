# 0009 - Identity and trust between Crews: explicit pairing

Status: Accepted

## Context

A2A defines no trust framework, no identity issuance and no registry.
Crew must decide how one Crew knows that a call really comes from another Crew, and what that Crew is then allowed to ask for.
The MVP has two owners who already know each other.
Published analyses of A2A name the attacks to design for: spoofed or poisoned Agent Cards, task replay, and instructions injected in the middle of a session.

## Options

| Option | For | Against |
| --- | --- | --- |
| Explicit pairing: a one-time invite, pinned public keys, short-lived signed tokens, per-peer grants | Two owners decide to trust each other, which matches the MVP. No certificate authority and no registry. Keys are asymmetric, so nothing secret is shared. | It does not scale to strangers. |
| A shared static key per peer | The least code. | A leaked key is a full impersonation until someone notices, and rotation is manual. |
| Mutual TLS | Strong binding to the connection. | Certificates must be issued and rotated, and it breaks behind proxies that end TLS. |
| An open trust layer: signed Agent Cards, a registry, decentralized identifiers and verifiable credentials | What an open network and reputation need. | The heaviest tooling, and the registry standards are still moving. |

## Decision

Two Crews trust each other through explicit pairing.
Each Crew has a signing key pair.
At pairing the two Crews exchange Agent Card URLs and public keys, and each side pins the other's key.
Every call carries a short-lived token signed by the caller, in the style of [RFC 7523](https://datatracker.ietf.org/doc/html/rfc7523), and the receiver checks it against the pinned key.
Trust is not the same as permission: each Peer Crew record carries a grant that lists the offered services, the rate, the budget and whether the owner must accept each task.

## Consequences

- Pairing is a Crew extension on top of A2A, and its steps are part of the frozen contracts ([design, section 6.8](../design.md#68-the-a2a-mapping)).
- A changed Agent Card or key does not change who is trusted.
  A key change needs a new pairing step.
- A new pair starts with an empty grant, so pairing alone allows nothing.
- There is no way to find a Crew that the owner does not already know.

## Revisit when

- Crews want to find peers they do not already know.
  The next steps are signed Agent Cards and a registry for discovery.
- An open network exists.
  Reputation and payments then become possible, and the payment standards to watch are [AP2](https://ap2-protocol.org/) and [x402](https://github.com/google-agentic-commerce/a2a-x402), which both have A2A extensions.

## Phase 0 result

The pinned-key token check is confirmed by the [A2A trial](../trials/a2a.md#authentication-and-version-handling); pairing itself is built in Phase 6.
See the [Phase 0 exit note](../trials/phase-0-exit.md).
