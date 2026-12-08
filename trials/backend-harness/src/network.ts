import { randomUUID } from 'node:crypto'
import { docker, hardening } from './sandbox.ts'

export const sandboxImage = 'crew-trial-backend-harness:node26'

export async function createNetwork(ports: { llm: number; tools: number }) {
  const suffix = randomUUID()
  const name = `crew-trial-sandbox-${suffix}`
  const relay = `crew-trial-relay-${suffix}`
  // Isolated gateway mode removes the host-facing bridge address as well as egress.
  await docker([
    'network',
    'create',
    '--internal',
    '--opt',
    'com.docker.network.bridge.gateway_mode_ipv4=isolated',
    name,
  ])
  let stopped = false
  const stop = async () => {
    if (stopped) return
    await docker(['rm', '--force', relay])
    await docker(['network', 'rm', name])
    stopped = true
  }
  const script = `
    const net = require('node:net');
    for (const [local, remote] of [[8080, ${ports.llm}], [8081, ${ports.tools}]]) {
      net.createServer(client => {
        const host = net.connect(remote, 'host.docker.internal');
        client.on('error', () => host.destroy());
        host.on('error', () => client.destroy());
        client.on('close', () => host.destroy());
        host.on('close', () => client.destroy());
        client.pipe(host).pipe(client);
      }).listen(local, '0.0.0.0');
    }
  `
  try {
    await docker([
      'create',
      '--name',
      relay,
      ...hardening,
      '--network',
      'bridge',
      '--add-host',
      'host.docker.internal:host-gateway',
      '--sysctl',
      'net.ipv4.ip_forward=0',
      sandboxImage,
      'node',
      '-e',
      script,
    ])
    await docker(['network', 'connect', '--alias', 'crew-relay', name, relay])
    await docker(['start', relay])
    // Readiness uses the relay's loopback, independent of host port publication.
    await docker([
      'exec',
      relay,
      'node',
      '-e',
      `
      const net = require('node:net');
      const deadline = Date.now() + 5000;
      function check() {
        const socket = net.connect(8081, '127.0.0.1');
        socket.once('connect', () => { socket.end(); });
        socket.once('error', () => { if (Date.now() > deadline) process.exit(1); else setTimeout(check, 10); });
      }
      check();
    `,
    ])
    return { name, relay, stop }
  } catch (error) {
    await docker(['rm', '--force', relay]).catch(() => {})
    await docker(['network', 'rm', name])
    throw error
  }
}
