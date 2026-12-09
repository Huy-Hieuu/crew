# 0005 - Sandbox: a hardened Docker container per run

Status: Accepted

## Context

A bot runs code and reads content that the owner did not write.
Once a Crew accepts tasks from another Crew, some of that content is hostile by assumption.
A bot must not be able to read another bot's files, reach a secret, or open a connection to an address of its choosing.
The first target is a self-hosted Crew for one owner, so the sandbox must also run on an ordinary machine.
The backend's CLI is signed in with the owner's subscription ([decision 0011](0011-model-payment.md)), so that login sits in the container where the CLI runs.

## Options

| Option | For | Against |
| --- | --- | --- |
| A hardened Docker container per run, with a persistent volume per bot | Runs anywhere, including a laptop. Simple to operate. The hardening flags are documented ([Agent SDK secure deployment](https://code.claude.com/docs/en/agent-sdk/secure-deployment)). | Containers share the host kernel, so the isolation depends on the setup. |
| The same containers on the [gVisor](https://github.com/google/gvisor) runtime | A user-space kernel between the bot and the host. It is a runtime switch, not a redesign. | Some overhead and some compatibility limits. |
| A microVM per run, for example self-hosted [E2B](https://github.com/e2b-dev/infra) on Firecracker (Apache-2.0) | A separate kernel per sandbox, with pause and resume. This is what hosting strangers' Crews needs. | Needs hosts with KVM and more operations work. |
| No sandbox: a process on the host | Nothing to build. | Not acceptable once a Crew accepts tasks from another Crew. |

## Decision

Crew has a Sandbox Provider interface, with a hardened Docker provider first.
The container drops all capabilities, runs as a non-root user, has no network except to the two gateways, and mounts only the bot's own session files and the vendor's login directory.
The backend's CLI runs there with its built-in tools switched off, so no code or file read chosen by the model happens in the sandbox.
A bot that needs a shell and files gets a workspace: a second hardened container with the bot's workspace files, no login and no network.
The bot reaches its workspace only through workspace tools at the Tool Gateway.
Each bot has its own volume for its session files and its workspace files.

## Consequences

- A bot's session files and workspace files live on its volume, so a new sandbox can resume a lost run.
- The login is in the sandbox but out of the model's reach, and the workspace where a bot's code runs holds no secret at all.
- Every shell command and file change of a bot is a tool call that the Tool Gateway checks and records.
- A sandbox exists while a run is active and for a short linger time after it, so a quick continuation starts warm ([design, section 4.4](../design.md#44-latency)).
  After that, a waiting task holds no running sandbox.
- The Sandbox Provider can answer `unknown`, and the Supervisor never relaunches on `unknown`.
- A kernel escape from a plain container is not covered.
  This is accepted for a self-hosted single owner and is not accepted for hosted multi-tenant use.

## Revisit when

- The server hosts Crews of people who do not trust each other.
  The next steps are the gVisor runtime for the same containers, then a microVM provider.
- The backend trial in Phase 0 of the [plan](../plan.md) shows that a backend cannot run with the network closed except to the gateways, or cannot run with its built-in tools off.

## Phase 0 result

Confirmed by the [harness trial](../trials/backend-harness.md) and both backend trials on Docker Desktop: the hardened container reaches only the two gateway addresses through a fixed-port relay.
See the [Phase 0 exit note](../trials/phase-0-exit.md).
