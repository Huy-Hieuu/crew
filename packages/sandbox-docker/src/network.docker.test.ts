import net from 'node:net'
import { once } from 'node:events'
import { networkInterfaces } from 'node:os'
import { rmSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { SandboxRef } from '@crew/contracts'
import {
  buildTestImage,
  docker,
  makeRunFilesDir,
  newCrewId,
  nodeIn,
  providerOptions,
  removeCrew,
  skipWithoutDocker,
  testImage,
} from './docker-test-support.ts'
import { createDockerSandboxProvider, type DockerSandboxProvider } from './provider.ts'

const skip = skipWithoutDocker('network.docker.test.ts')

// Each test listener greets with its own name, so a connection proves which listener it reached.
// They bind on 0.0.0.0 so the relay can reach them through host-gateway on Linux and Docker Desktop.
async function greeter(name: string): Promise<{ server: net.Server; port: number }> {
  const server = net.createServer((socket) => socket.end(name))
  server.listen(0, '0.0.0.0')
  await once(server, 'listening')
  return { server, port: (server.address() as net.AddressInfo).port }
}

// Runs inside the sandbox: argv is a JSON list of [host, port]; prints, per target, the greeting or null.
const connectProbe = `
const net = require('node:net')
const attempt = ([host, port]) => new Promise((resolve) => {
  let data = ''
  let connected = false
  const socket = net.connect({ host, port: Number(port), timeout: 3000 })
  socket.on('connect', () => { connected = true })
  socket.on('data', (chunk) => { data += chunk })
  socket.on('timeout', () => { socket.destroy(); resolve(null) })
  socket.on('error', () => resolve(null))
  socket.on('close', () => resolve(connected ? data : null))
})
Promise.all(JSON.parse(process.argv[1]).map(attempt)).then((r) => process.stdout.write(JSON.stringify(r)))
`

const resolveProbe = `
const dns = require('node:dns')
const resolver = new dns.promises.Resolver({ timeout: 1000, tries: 1 })
const lookup = dns.promises.lookup(process.argv[1]).then(() => true, () => false)
const resolve4 = resolver.resolve4(process.argv[1]).then(() => true, () => false)
const deadline = new Promise((resolve) => setTimeout(() => resolve(false), 15000))
Promise.all([Promise.race([lookup, deadline]), resolve4]).then((r) => process.stdout.write(JSON.stringify(r)))
`

describe.skipIf(skip)('closed sandbox network', () => {
  const crewId = newCrewId()
  const runFilesDir = makeRunFilesDir()
  const servers: net.Server[] = []
  let provider: DockerSandboxProvider
  let sandbox: SandboxRef
  let otherPort: number

  beforeAll(async () => {
    const model = await greeter('model')
    const sandboxListener = await greeter('sandbox')
    const other = await greeter('other')
    servers.push(model.server, sandboxListener.server, other.server)
    otherPort = other.port
    const opts = providerOptions(crewId)
    provider = createDockerSandboxProvider({
      ...opts,
      network: {
        ...opts.network,
        forwards: [
          { name: 'model-gateway', port: 4402, target: `host.docker.internal:${model.port}` },
          { name: 'sandbox-gateway', port: 4401, target: `host.docker.internal:${sandboxListener.port}` },
        ],
      },
    })
    await buildTestImage()
    await provider.ensureNetwork()
    // Running it again reuses the network and the relay.
    await provider.ensureNetwork()
    sandbox = await provider.start({
      crew_id: crewId,
      bot_id: 'bot1',
      run_id: 'run1',
      image: testImage,
      volume: await provider.ensureVolume('bot1'),
      run_files_dir: runFilesDir,
      network: 'gateways',
      mount_login: true,
    })
  }, 600_000)

  afterAll(async () => {
    await removeCrew(crewId, `crew-${crewId}-sandbox`)
    for (const server of servers) server.close()
    rmSync(runFilesDir, { recursive: true, force: true })
  }, 120_000)

  it('reaches the two gateway names through the relay', async () => {
    const reached = JSON.parse(
      await nodeIn(
        sandbox.id,
        connectProbe,
        JSON.stringify([
          ['model-gateway', 4402],
          ['sandbox-gateway', 4401],
        ]),
      ),
    )
    expect(reached).toEqual(['model', 'sandbox'])
  }, 60_000)

  it('cannot reach public addresses, another host port or an unopened relay port', async () => {
    const bridgeGateway = await docker([
      'network',
      'inspect',
      'bridge',
      '--format',
      '{{(index .IPAM.Config 0).Gateway}}',
    ])
    const hostAddresses = Object.values(networkInterfaces())
      .flatMap((list) => list ?? [])
      .filter((a) => a.family === 'IPv4' && !a.internal)
      .map((a) => a.address)
    const targets: [string, number][] = [
      ['1.1.1.1', 443],
      ['8.8.8.8', 53],
      ['host.docker.internal', otherPort],
      ['model-gateway', 9999],
      ['sandbox-gateway', otherPort],
      ...[bridgeGateway, ...hostAddresses].filter(Boolean).map((host): [string, number] => [host, otherPort]),
    ]
    const reached = JSON.parse(await nodeIn(sandbox.id, connectProbe, JSON.stringify(targets)))
    expect(Object.fromEntries(targets.map(([host, port], i) => [`${host}:${port}`, reached[i]]))).toEqual(
      Object.fromEntries(targets.map(([host, port]) => [`${host}:${port}`, null])),
    )
  }, 60_000)

  it('cannot resolve an external name', async () => {
    expect(JSON.parse(await nodeIn(sandbox.id, resolveProbe, 'example.com'))).toEqual([false, false])
  }, 60_000)

  it('joins only the closed network', async () => {
    const networks = JSON.parse(
      await docker(['container', 'inspect', '--format', '{{json .NetworkSettings.Networks}}', sandbox.id]),
    )
    expect(Object.keys(networks)).toEqual([`crew-${crewId}-sandbox`])
  }, 60_000)
})
