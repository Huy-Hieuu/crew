// The closed sandbox network: an internal Docker network with an isolated gateway, and one relay container.
// The recipe comes from docs/trials/backend-harness.md.
// A sandbox joins only the internal network, where the relay answers the configured gateway names.
// The relay also sits on the default bridge and pipes each name's port to one fixed host listener.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { hardeningFlags, isDockerError, type Docker } from './docker.ts'
import { parseRoute } from './relay.ts'

export interface SandboxNetworkOptions {
  name: string
  relayName: string
  /** Each name is a network alias of the relay; the relay listens on `port` and forwards to `target` (`host:port`). */
  forwards: { name: string; port: number; target: string }[]
}

const packageDir = fileURLToPath(new URL('..', import.meta.url))
const relayDockerfile = fileURLToPath(new URL('../relay/Dockerfile', import.meta.url))
const relaySource = fileURLToPath(new URL('./relay.ts', import.meta.url))
const gatewayModeOption = 'com.docker.network.bridge.gateway_mode_ipv4'
const buildTimeoutMs = 300_000
const readyTimeoutMs = 10_000
const dnsName = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/

/** Built from the package files, so a changed relay gets a new tag and replaces the old container. */
export function relayImageTag(): string {
  const hash = createHash('sha256').update(readFileSync(relayDockerfile)).update(readFileSync(relaySource))
  return `crew-sandbox-relay:${hash.digest('hex').slice(0, 12)}`
}

/**
 * Creates the internal network and the relay, or checks and reuses them.
 * Idempotent and safe to run at every server start.
 * It fails, without any weaker fallback, when the daemon cannot create an isolated internal network.
 */
export async function ensureSandboxNetwork(docker: Docker, crewId: string, opts: SandboxNetworkOptions): Promise<void> {
  const routes = opts.forwards.map((forward) => {
    if (!dnsName.test(forward.name)) throw new Error(`Invalid gateway name: ${forward.name}`)
    return `${forward.port}=${forward.target}`
  })
  const ports = routes.map((route) => parseRoute(route).port)
  if (routes.length === 0 || new Set(ports).size !== ports.length) {
    throw new Error('The relay needs at least one forward and a distinct port for each')
  }
  const image = relayImageTag()
  await ensureImage(docker, image)
  await ensureNetwork(docker, crewId, opts.name)

  const config = createHash('sha256')
    .update(JSON.stringify([image, opts.name, opts.forwards]))
    .digest('hex')
  const relay = await inspectRelay(docker, opts.relayName)
  let reused = false
  if (relay && relay.config === config && relay.networks.includes(opts.name)) {
    // A stopped relay whose network endpoint went stale cannot start again; it is then rebuilt below.
    reused =
      relay.running ||
      (await docker(['start', opts.relayName]).then(
        () => true,
        () => false,
      ))
  }
  if (!reused) {
    if (relay) await docker(['rm', '--force', opts.relayName])
    await createRelay(docker, crewId, opts, image, config, routes)
  }
  await waitForRelay(docker, opts.relayName, ports)
}

async function ensureImage(docker: Docker, image: string): Promise<void> {
  try {
    await docker(['image', 'inspect', '--format', '{{.Id}}', image])
  } catch (error) {
    if (!isDockerError(error, 'no_such_object')) throw error
    await docker(['build', '--tag', image, '--file', relayDockerfile, packageDir], { timeoutMs: buildTimeoutMs })
  }
}

async function ensureNetwork(docker: Docker, crewId: string, name: string): Promise<void> {
  let network = await inspectNetwork(docker, name)
  if (!network) {
    try {
      await docker([
        'network',
        'create',
        '--internal',
        '--opt',
        `${gatewayModeOption}=isolated`,
        '--label',
        `crew.crew_id=${crewId}`,
        name,
      ])
    } catch (error) {
      // Another process may have created it at the same time; the check below decides.
      if (!/already exists/i.test(String(error))) throw error
    }
    network = await inspectNetwork(docker, name)
  }
  if (!network?.Internal || network.Options?.[gatewayModeOption] !== 'isolated') {
    throw new Error(`Docker network ${name} exists but is not internal with an isolated gateway`)
  }
}

interface NetworkInspect {
  Internal?: boolean
  Options?: Record<string, string>
}

async function inspectNetwork(docker: Docker, name: string): Promise<NetworkInspect | undefined> {
  try {
    return JSON.parse(await docker(['network', 'inspect', '--format', '{{json .}}', name])) as NetworkInspect
  } catch (error) {
    if (isDockerError(error, 'no_such_object')) return undefined
    throw error
  }
}

interface ContainerInspect {
  Config?: { Labels?: Record<string, string> | null }
  State?: { Running?: boolean }
  NetworkSettings?: { Networks?: Record<string, unknown> | null }
}

async function inspectRelay(docker: Docker, name: string) {
  let data: ContainerInspect
  try {
    data = JSON.parse(await docker(['container', 'inspect', '--format', '{{json .}}', name])) as ContainerInspect
  } catch (error) {
    if (isDockerError(error, 'no_such_object')) return undefined
    throw error
  }
  return {
    config: data.Config?.Labels?.['crew.relay_config'],
    running: data.State?.Running === true,
    networks: Object.keys(data.NetworkSettings?.Networks ?? {}),
  }
}

async function createRelay(
  docker: Docker,
  crewId: string,
  opts: SandboxNetworkOptions,
  image: string,
  config: string,
  routes: string[],
): Promise<void> {
  try {
    await docker([
      'create',
      '--name',
      opts.relayName,
      '--label',
      `crew.crew_id=${crewId}`,
      '--label',
      'crew.role=relay',
      '--label',
      `crew.relay_config=${config}`,
      ...hardeningFlags,
      '--pids-limit',
      '64',
      '--memory',
      '128m',
      '--cpus',
      '0.5',
      '--network',
      'bridge',
      '--add-host',
      'host.docker.internal:host-gateway',
      '--sysctl',
      'net.ipv4.ip_forward=0',
      // The relay runs without capabilities, so a configured port below 1024 needs this to be listenable.
      '--sysctl',
      'net.ipv4.ip_unprivileged_port_start=0',
      image,
      ...routes,
    ])
    const aliases = opts.forwards.flatMap((forward) => ['--alias', forward.name])
    await docker(['network', 'connect', ...aliases, opts.name, opts.relayName])
    await docker(['start', opts.relayName])
  } catch (error) {
    await docker(['rm', '--force', opts.relayName]).catch(() => {})
    throw error
  }
}

// Readiness uses the relay's own loopback, so no port is ever published.
const readyScript = `
const net = require('node:net')
const deadline = Date.now() + ${readyTimeoutMs}
const check = (port) => new Promise((resolve) => {
  const socket = net.connect(Number(port), '127.0.0.1')
  socket.once('connect', () => { socket.destroy(); resolve() })
  socket.once('error', () => {
    if (Date.now() > deadline) process.exit(1)
    setTimeout(() => check(port).then(resolve), 50)
  })
})
Promise.all(process.argv.slice(1).map(check)).then(() => process.exit(0))
`

async function waitForRelay(docker: Docker, relayName: string, ports: number[]): Promise<void> {
  await docker(['exec', relayName, 'node', '-e', readyScript, ...ports.map(String)], {
    timeoutMs: readyTimeoutMs + 15_000,
  })
}
