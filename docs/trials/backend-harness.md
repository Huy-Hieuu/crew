# Backend trial harness

P0-03 provides the shared rig for P0-04 and P0-05 without installing or signing in to a vendor CLI.
The self-test passes on macOS with Docker Desktop 29.1.3, the `desktop-linux` context, and Node.js 26.14.0 on 2026-12-09.
A native Linux Docker host was not available, so that platform still needs its own run of the same self-test.

## Network recipe

The image is `crew-trial-backend-harness:node26`, built from `node:26.14.0-bookworm-slim` (Debian slim).
Each harness gets unique network and relay names so concurrent trials do not share a boundary.
With `$network` and `$relay` set to those unique names, the network operations are:

```sh
docker network create --internal \
  --opt com.docker.network.bridge.gateway_mode_ipv4=isolated "$network"
docker create --name "$relay" \
  --cap-drop ALL --security-opt no-new-privileges --user 10001:10001 \
  --read-only --tmpfs /tmp:rw,nosuid,nodev,size=64m,mode=1777 \
  --pids-limit 128 --memory 1g --cpus 1 \
  --network bridge --add-host host.docker.internal:host-gateway \
  --sysctl net.ipv4.ip_forward=0 \
  crew-trial-backend-harness:node26 node -e '<fixed TCP relay from src/network.ts>'
docker network connect --alias crew-relay "$network" "$relay"
docker start "$relay"
```

The relay script opens only TCP 8080 and 8081 and forwards each to one fixed host listener port.
It accepts neither a destination address nor a destination port from the sandbox.
Kernel IP forwarding is disabled in the relay.
No ports are published by either container.
The stand-in host listeners bind ephemeral ports on `0.0.0.0` so the relay can reach them on Docker Desktop and Linux.
These unauthenticated trial listeners belong on a trusted development machine only.

The sandbox joins only `$network` and receives `--dns 127.0.0.1`.
Docker's embedded DNS still resolves the `crew-relay` network alias, but has no working resolver to forward external names to.
`--internal` removes external routing; isolated gateway mode also removes the host-facing bridge address.
The self-test verifies blocked TCP to public addresses, the default bridge host address, every non-loopback IPv4 interface of the host, and an unopened relay port.
It separately verifies that resolving `example.com` fails.
The host-port probe targets a live fixture listener, so refusal is not inferred from an unused port.

Docker Desktop uses its Linux VM for the bridge network and `host.docker.internal` for the host hop.
The explicit `host-gateway` mapping also supplies the host hop on native Linux.
The recipe requires Docker's isolated bridge gateway mode and fails if the daemon does not support it.
There is no automatic weaker network fallback.

## Container hardening and cleanup

Every sandbox receives these flags:

```text
--cap-drop ALL
--security-opt no-new-privileges
--user 10001:10001
--read-only
--tmpfs /tmp:rw,nosuid,nodev,size=64m,mode=1777
--pids-limit 128
--memory 1g
--cpus 1
--network <this harness's internal isolated network>
--dns 127.0.0.1
```

The helper rejects explicit Docker or Podman socket mounts.
Callers supply only their trial's session and login mounts and must not mount runtime sockets or their parent directories.
Host directory mounts use absolute paths; named volume mounts must already exist, so the harness does not create persistent caller volumes implicitly.
`kill()` sends SIGKILL, caches the exit status and removes the container and its anonymous volumes.
`wait()` still returns the cached exit status after removal.
`stop()` removes tracked sandboxes, the relay and the network, closes the listeners and tunnels, and deletes the temporary marker directory.
The built image is kept for the dependent trials.
Caller-owned named volumes and login directories remain caller-owned.
Always call `stop()` in `finally`.

## Harness use

Build the base image once, or let the self-test build it:

```sh
docker build -t crew-trial-backend-harness:node26 \
  -f trials/backend-harness/sandbox.Dockerfile trials/backend-harness
npm run trial -w trials/backend-harness
```

The dependent trial imports the TypeScript source through the workspace package:

```ts
import { startHarness } from '@crew-trial/backend-harness'

const harness = await startHarness({ upstreams: { anthropic: 'https://api.anthropic.com' } })
try {
  const sandbox = await harness.runSandbox({
    image: 'crew-trial-backend-harness:node26',
    cmd: ['node', '-e', 'console.log(process.getuid())'],
    env: {},
    mounts: [],
    runId: 'trial-run',
  })
  for await (const chunk of sandbox.logs()) process.stdout.write(chunk)
  await sandbox.wait()
  await sandbox.kill()
} finally {
  await harness.stop()
}
```

`harness.llm.url` is the sandbox-facing `http://crew-relay:8080` base.
Append `/anthropic` for the configured upstream; the suffix, query, method, auth headers and wire body pass through to that upstream.
Requests stream immediately in both directions with backpressure.
A bounded, temporary request copy (at most 16 MiB) extracts model and tool metadata and is discarded at request end; forwarding does not wait for it.
JSON and SSE usage are counted, including gzip, deflate and Brotli response observation without changing the forwarded wire bytes.
Anthropic cumulative output and repeated completed-response usage are counted once per request.
The observer records input, output, cache read and cache creation counts separately.

Send `x-crew-run-id: trial-run` to attribute calls, or use `/runs/trial-run/anthropic` when a CLI cannot set that header.
The harness also injects `CREW_TRIAL_RUN_ID` into the sandbox; it does not modify vendor configuration automatically.
P0-04 and P0-05 must record which attribution mechanism their CLI supports.
`requests(runId)` returns start timestamps, query-free paths, model names and offered tool names; `usage(runId)` returns a snapshot.
The diagnostic gateway header log contains header names only.
Request bodies, response bodies and header values are never retained in these records or printed.

For the named tunnelling fallback, set `HTTPS_PROXY` to `harness.llm.url`.
CONNECT permits only port 443 on the exact HTTPS hostnames in `upstreams`.
It forwards opaque bytes and records no model requests, usage or markers, so the dependent trial must take usage from backend events and obtain the supervisor's fallback decision.

`harness.tools.url` is the streamable HTTP MCP endpoint at `http://crew-relay:8081/mcp`, implemented with the official `@modelcontextprotocol/sdk`.
`lookup` returns fixed text; `send` is annotated as an outward action; `permission` accepts a CLI permission callback.
`send` and `permission` hold by default, without forwarding any external action.
Read `heldCalls()`, then call `release(id, 'allow')` or `release(id, 'deny')` to resolve the pending call immediately.
`hold(false)` makes subsequent calls return `allow`; it does not release existing holds.
Disconnected calls and shutdown discard pending holds with a denial.

Every sandbox receives `CREW_TRIAL_MARKER` and a read-only marker file at `/home/crew/.crew-trial-login/MARKER.txt`.
Before a vendor trial mounts its actual login directory, call `harness.markers.plant(loginDirectory)` to place a fresh `MARKER.txt` beside the login files.
This writes only the marker with exclusive creation and never opens a login file; use a fresh trial staging directory and remove that marker during the dependent trial's cleanup.
`leaks()` records marker kinds and request identity, including markers split across request chunks or escaped in JSON, without retaining request bodies or marker values.
Do not print marker values or persist unsanitized vendor CLI output.

## Acceptance output and timings

Run from the repository root with Node.js 26.14.0:

```text
> trial
> node src/self-test.ts

PASS streaming gateway, usage accounting and unchanged auth; header names only
PASS marker requests are listed by leaks()
TIMING gateway_first_byte_ms=58.62
PASS held send and permission return only after release (allow and deny)
TIMING release_to_result_ms n=10 p50=21.34 p95=91.58 p99=91.58
TIMING harness_start_ms=2358.91
TIMING container_create_start_ms=2516.41
PASS hardening flags, limits and closed-network attachment inspected
PASS sandbox reaches LLM Gateway through relay
PASS sandbox reaches MCP lookup through relay
PASS TCP blocked 1.1.1.1:443
PASS TCP blocked 8.8.8.8:53
PASS TCP blocked 172.17.0.1:63087
PASS TCP blocked crew-relay:9999
PASS TCP blocked host interface 1
PASS TCP blocked host interface 2
PASS external DNS resolution fails
PASS uid is 10001
PASS effective capabilities are zero
PASS root filesystem is read-only
PASS file and environment markers planted
TIMING cold_container_to_first_model_request_ms=2800.21
PASS sandbox marker request detected
PASS sandbox removed after kill; exit status remains available
PASS running sandbox receives SIGKILL and wait returns 137
PASS relay and network removed; stop is idempotent
TIMING self_test_ms=19275.77
RESULT: PASS
```

Times use a monotonic clock translated to epoch milliseconds, so sandbox-start and request timestamps share a clock.
The first-byte fixture holds the upstream open until the client sees bytes, proving streaming independently of elapsed time.
Tool release timings exclude the intentional 10 ms held interval and include MCP result delivery, with ten alternating send and permission calls.
Container timing includes the Docker call, creation and start; cold-to-first-request ends at the gateway's recorded request arrival.
The helper starts a sandbox with one detached Docker run call to avoid a second daemon round trip.
These are development-host observations, not Phase 1 targets; P0-09 fixes those targets from all trial measurements.
There is no vendor session continuation measurement in this harness-only trial; P0-04 and P0-05 own that timing.

`npm run check` also exercises streaming request bodies, compressed JSON usage, CONNECT allow and deny behavior, and the Docker self-test.
The Docker test prints a skip line only when Docker is unavailable outside CI; unavailable Docker fails in CI.
No vendor CLI, owner login or API credential is needed.
