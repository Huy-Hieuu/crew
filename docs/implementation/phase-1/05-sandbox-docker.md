# P1-05 - Docker Sandbox Provider

Phase: 1.
Wave: 2.
Depends on: P1-01.
Can run in parallel with: P1-02, P1-06, P1-07, P1-08.
Needs: Docker.

## Goal

Build the Docker Sandbox Provider: hardened containers, one volume per bot, and a closed network from which a sandbox reaches only the two gateway addresses.
It implements the Sandbox Provider interface, including the honest `unknown` answer.

## Read first

- [Plan, Phase 1](../../plan.md#phase-1---one-task-end-to-end), acceptance criterion 5.
- [Design 3.5 Sandbox](../../design.md#35-sandbox), [6.4 The Sandbox Provider interface](../../design.md#64-the-sandbox-provider-interface), [9.2](../../design.md#92-credential-isolation) and [9.7](../../design.md#97-isolation-between-crews-and-between-bots).
- [Decision 0005](../../decisions/0005-sandbox.md).
- `docs/trials/backend-harness.md` (the network recipe and container flags) and `docs/trials/backend-claude-code.md` (the mount layout for the login directory and the session files).
- `packages/contracts` (P1-01): `SandboxProvider`, `SandboxSpec`, `SandboxRef`, `VolumeRef`.

## Create

```text
packages/sandbox-docker/package.json        @crew/sandbox-docker
packages/sandbox-docker/src/index.ts
packages/sandbox-docker/src/docker.ts        a thin wrapper over the docker CLI (execFile, JSON output, timeouts)
packages/sandbox-docker/src/network.ts       ensureSandboxNetwork(): the internal network and the relay
packages/sandbox-docker/src/provider.ts      createDockerSandboxProvider()
packages/sandbox-docker/relay/               the relay image: forwards only the configured gateway ports
packages/sandbox-docker/src/*.test.ts
packages/sandbox-docker/src/*.docker.test.ts
```

## Interfaces and data shapes

```ts
export function createDockerSandboxProvider(opts: DockerProviderOptions): SandboxProvider & { ensureNetwork(): Promise<void> }

export interface DockerProviderOptions {
  crewId: string
  dockerBin?: string                      // default 'docker'
  commandTimeoutMs?: number               // a docker command slower than this is an 'unknown' answer
  network: { name: string; relayName: string; forwards: { name: string; port: number; target: string }[] }
  loginDir: { hostPath: string; mountAs: string }   // layout from the Claude Code trial note
  limits: { memory: string; cpus: string; pids: number }
}
```

- Volumes are named `crew-<crew_id>-bot-<bot_id>`, labelled `crew.crew_id` and `crew.bot_id`; `ensureVolume` is idempotent.
- Containers are labelled `crew.crew_id`, `crew.run_id` and `crew.bot_id`, so `list(crewId)` and the Phase 2 reconciler can find them.
- `start(spec)` runs the image with the flags from the harness note: `--cap-drop ALL`, `--security-opt no-new-privileges`, a non-root user, a read-only root with a `tmpfs` for `/tmp`, memory, CPU and PID limits, no Docker socket, the closed network only, the bot volume, the login directory as the trial note says, and the run's files (run spec and run token) mounted read-only at `/run/crew/`.
  It never passes a secret through an environment variable or a command-line argument.
- The relay forwards exactly two names to the host: `model-gateway` and `sandbox-gateway`.
- `status(ref)` maps `docker inspect`: running to `running`; exited or dead to `exited`; "no such container" to `missing`; any other error, a timeout, or a Docker daemon that does not answer to `unknown`.
- `stop(ref)` stops with a short grace period, then removes the container; stopping a missing container is not an error.

## Steps

1. Write the docker wrapper with a timeout on every command.
2. Write the network setup from the harness recipe; it is idempotent and safe to run at every server start.
3. Write the provider.
4. Write unit tests with a fake `docker` executable (a small script on `PATH` that answers from fixtures) for the status mapping and for the exact flags passed to `docker run`.
5. Write the Docker tests below.

## Acceptance

Vitest tests, all passing:

1. `provider.test.ts` (fake docker): `docker run` receives every hardening flag and no secret in its arguments or environment; each `docker inspect` answer maps to the right status; a timeout and a daemon error both give `unknown`.
2. `volume.docker.test.ts`: `ensureVolume` twice gives one volume; a file written by one container on the volume is read by the next.
3. `hardening.docker.test.ts`: inside a started sandbox, `id -u` is not 0, the effective capabilities are all zero, writing to `/` fails, and `/var/run/docker.sock` does not exist.
4. `network.docker.test.ts`: inside a started sandbox, connections to `model-gateway` and `sandbox-gateway` reach test listeners on the host; connections to `1.1.1.1:443`, `8.8.8.8:53` and another host port fail; resolving `example.com` fails.
5. `lifecycle.docker.test.ts`: `start`, `status` (running), `stop`, `status` (missing); `list` returns only this Crew's sandboxes.

`npm run check` passes, and the Docker tests pass in CI.

## Out of scope

- Workspace containers (Phase 4).
- Linger time and suspend (Phase 2).
- Building the Agent Runner image (P1-09).

## Deliverable

One pull request titled `P1-05: Docker Sandbox Provider`.
