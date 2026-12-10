// The network probe of acceptance criterion 5: a sandbox started through the Docker Sandbox Provider with the spec of a
// run (the sandbox network, the bot's volume, the login mount, the sandbox image), whose command is this probe instead
// of the Agent Runner. It prints one JSON line: which targets answered TCP, HTTP and DNS.
import { randomUUID } from 'node:crypto'
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { SandboxSpec } from '@crew/contracts'
import { createDockerSandboxProvider } from '@crew/sandbox-docker'
import { loginDir } from '@crew/server/src/bootstrap.ts'
import { MODEL_GATEWAY_NAME, SANDBOX_GATEWAY_NAME } from '@crew/server/src/wire.ts'
import { BOT_ID, CREW_ID, docker, IMAGE, until } from './stack.ts'
import type { Stack } from './stack.ts'

export interface ProbeTarget {
  name: string
  host: string
  port: number
  /** Also send `GET <path>` and record the HTTP status. */
  path?: string
  /** Also resolve the host name with the sandbox's DNS. */
  dns?: boolean
}

export interface ProbeResult {
  name: string
  /** The TCP connection opened. */
  tcp: boolean
  /** The HTTP status answered, or null when there was no HTTP answer. */
  http: number | null
  /** The host name resolved, or null when not asked. */
  dns: boolean | null
}

const PROBE_LINE = 'CREW_PROBE '

// Runs inside the sandbox with `node -e`: argv[1] is the JSON list of targets. Each attempt gives up after 3 s.
const probeSource = `
const net = require('node:net')
const http = require('node:http')
const dns = require('node:dns')
const timeoutMs = 3000
const deadline = (value) => new Promise((resolve) => setTimeout(() => resolve(value), timeoutMs + 2000))
const tcp = ({ host, port }) => new Promise((resolve) => {
  const socket = net.connect({ host, port, timeout: timeoutMs })
  socket.on('connect', () => { socket.destroy(); resolve(true) })
  socket.on('timeout', () => { socket.destroy(); resolve(false) })
  socket.on('error', () => resolve(false))
})
const get = ({ host, port, path }) => new Promise((resolve) => {
  const req = http.get({ host, port, path, timeout: timeoutMs }, (res) => { res.resume(); resolve(res.statusCode ?? null) })
  req.on('timeout', () => { req.destroy(); resolve(null) })
  req.on('error', () => resolve(null))
})
const lookup = (host) => dns.promises.lookup(host).then(() => true, () => false)
const one = async (t) => ({
  name: t.name,
  tcp: await Promise.race([tcp(t), deadline(false)]),
  http: t.path ? await Promise.race([get(t), deadline(null)]) : null,
  dns: t.dns ? await Promise.race([lookup(t.host), deadline(false)]) : null,
})
Promise.all(JSON.parse(process.argv[1]).map(one)).then((results) => {
  process.stdout.write('${PROBE_LINE}' + JSON.stringify(results) + '\\n')
})
`

/** The default bridge's gateway address: host-gateway on Linux, where the server's sandbox-facing listeners bind. */
async function bridgeGateway(): Promise<string | null> {
  const out = await docker(['network', 'inspect', 'bridge', '--format', '{{range .IPAM.Config}}{{.Gateway}} {{end}}'])
  return out.stdout.split(/\s+/).find((a) => /^\d+\.\d+\.\d+\.\d+$/.test(a)) ?? null
}

/** The targets: the two gateway names must answer; public addresses, the owner listener and DNS must not. */
export async function probeTargets(stack: Stack): Promise<{ reach: ProbeTarget[]; blocked: ProbeTarget[] }> {
  const gateway = await bridgeGateway()
  const owner = stack.ports.api
  return {
    reach: [
      // Without a run token the Model Gateway answers 401, which proves the request reached it.
      { name: 'model-gateway', host: MODEL_GATEWAY_NAME, port: stack.ports.model, path: '/anthropic/v1/messages' },
      { name: 'sandbox-gateway', host: SANDBOX_GATEWAY_NAME, port: stack.ports.sandbox, path: '/mcp' },
    ],
    blocked: [
      { name: '1.1.1.1:443', host: '1.1.1.1', port: 443 },
      { name: '8.8.8.8:53', host: '8.8.8.8', port: 53 },
      { name: 'owner listener via host.docker.internal', host: 'host.docker.internal', port: owner, path: '/' },
      ...(gateway === null
        ? []
        : [{ name: 'owner listener via the bridge gateway', host: gateway, port: owner, path: '/' }]),
      { name: 'example.com', host: 'example.com', port: 443, dns: true },
    ],
  }
}

/** Starts the probe sandbox, waits for it to exit, reads its line from `docker logs` and removes it. */
export async function runProbe(
  stack: Stack,
  targets: ProbeTarget[],
): Promise<{ runId: string; results: ProbeResult[] }> {
  // The same provider configuration as the server's (apps/server/src/wire.ts); start() does not touch the network.
  const provider = createDockerSandboxProvider({
    crewId: CREW_ID,
    network: { name: `crew-${CREW_ID}-sandbox`, relayName: `crew-${CREW_ID}-relay`, forwards: [] },
    loginDir: { hostPath: loginDir(stack.home), mountAs: '/login' },
    limits: { memory: '1g', cpus: '1', pids: 256 },
  })
  const runId = `probe-${randomUUID().slice(0, 8)}`
  stack.ownRun(runId)
  // The probe reads no run file; the directory holds placeholders so the mount is the same as a run's.
  const runFilesDir = join(stack.home, 'probe-run-files', runId)
  mkdirSync(runFilesDir, { recursive: true, mode: 0o755 })
  chmodSync(runFilesDir, 0o755)
  for (const name of ['run-spec.json', 'run-token', 'model-token']) {
    writeFileSync(join(runFilesDir, name), name.endsWith('.json') ? '{}\n' : 'probe-placeholder\n', { mode: 0o644 })
  }
  const spec: SandboxSpec = {
    crew_id: CREW_ID,
    bot_id: BOT_ID,
    run_id: runId,
    image: IMAGE,
    volume: await provider.ensureVolume(BOT_ID),
    run_files_dir: runFilesDir,
    network: 'gateways',
    mount_login: true,
    command: ['node', '-e', probeSource, JSON.stringify(targets)],
  }
  const ref = await provider.start(spec)
  try {
    await until(async () => (await provider.status(ref)) === 'exited', 120_000, 'the probe sandbox to exit')
    const logs = await docker(['logs', ref.id])
    const line = logs.stdout.split('\n').find((l) => l.startsWith(PROBE_LINE))
    if (line === undefined) throw new Error(`the probe printed no result:\n${logs.stdout}\n${logs.stderr}`)
    return { runId, results: JSON.parse(line.slice(PROBE_LINE.length)) as ProbeResult[] }
  } finally {
    await provider.stop(ref)
  }
}
