# 0002 - Hosting shape: one Crew server, self-hosted single owner first

Status: Proposed - default, awaiting owner confirmation

## Context

Crew must work for one person who runs it for themselves, and later for a service that hosts Crews for many people.
Two questions are decided together here: how a deployment is shaped, and which of the two uses is the first target.
A Crew must be reachable while its owner is away, because another Crew may delegate to it at any time.

## Options

How a deployment is shaped:

| Option | For | Against |
| --- | --- | --- |
| One Crew server that hosts one or many Crews | One build for self-hosted and hosted use. A Crew is a tenant, isolated by its own data directory and by a sandbox per bot. Scale by adding sandbox hosts, then by adding servers and moving Crews between them. | The server must open the right Crew's directory for every request. |
| One full stack per Crew | The strongest isolation. | Operating cost grows with every user, and upgrades become a fleet problem. |
| A local-first app per user with peer-to-peer links | No server to host. | A Crew is offline when the laptop sleeps, so a peer cannot delegate to it. Reaching it through home networks is hard. |

Which use comes first:

| Option | For | Against |
| --- | --- | --- |
| A self-hosted Crew for one owner | The owner trusts the operator, because they are the same person. A plain container is enough isolation. No account management. | It does not yet prove multi-tenant operation. |
| A hosted service for many owners | Closer to a product people can sign up for. | It needs the stronger sandbox, quotas per Crew and account management before the Crew Network phase. |

## Decision

One Crew server hosts one or many Crews, with the same build for self-hosted and hosted use.
The first target is a self-hosted Crew for one owner.
Crews always talk to each other through the Crew Gateway, even when they live on the same server.
The MVP proves independence by running the two Crews as two separate deployments.

## Consequences

- Each Crew has its own data directory and database file ([decision 0014](0014-storage.md)), and every row carries the Crew id from the first schema.
- The stronger sandbox, quotas per Crew and account management stay beyond the MVP.
- If the project owner chooses a hosted service as the first target, those three items move to before Phase 6 of the [plan](../plan.md).
- A self-hosted owner signs in to the vendors' CLIs with their own subscriptions ([decision 0011](0011-model-payment.md)).
  A hosted service cannot use its users' plan logins under the vendors' terms today, so it needs the API key option first.
- A self-hosted Crew needs a reachable address to receive tasks from a peer.
  It can still delegate out without one, because results are collected by polling.

## Revisit when

- The project owner wants a hosted service before a self-hosted release.
- A customer requires a dedicated stack per Crew.
