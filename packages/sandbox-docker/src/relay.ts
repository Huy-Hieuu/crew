// The relay of the closed sandbox network.
// It listens on a fixed list of TCP ports and pipes each connection to one fixed host listener.
// It never accepts a destination address or port from a sandbox.
// The relay image (relay/Dockerfile) runs this file as `node /relay/relay.ts <port>=<host>:<port> ...`,
// so it imports only Node built-ins.
import net from 'node:net'

export interface RelayRoute {
  port: number
  host: string
  hostPort: number
}

/** Parses `<listen port>=<target host>:<target port>`. */
export function parseRoute(arg: string): RelayRoute {
  const match = /^(\d{1,5})=([A-Za-z0-9.-]+):(\d{1,5})$/.exec(arg)
  const port = Number(match?.[1])
  const hostPort = Number(match?.[3])
  const portsValid = [port, hostPort].every((p) => Number.isInteger(p) && p > 0 && p < 65536)
  if (!match?.[2] || !portsValid) throw new Error(`Invalid relay route: ${arg}`)
  return { port, host: match[2], hostPort }
}

export async function startRelay(routes: RelayRoute[], listenHost = '0.0.0.0'): Promise<net.Server[]> {
  const servers: net.Server[] = []
  for (const route of routes) {
    // Half-open sockets let one direction finish while the other still flows, as HTTP clients expect.
    const server = net.createServer({ allowHalfOpen: true }, (client) => {
      const upstream = net.connect({ port: route.hostPort, host: route.host, allowHalfOpen: true })
      client.on('error', () => upstream.destroy())
      upstream.on('error', () => client.destroy())
      client.on('close', () => upstream.destroy())
      upstream.on('close', () => client.destroy())
      client.pipe(upstream).pipe(client)
    })
    const { promise, resolve, reject } = Promise.withResolvers<void>()
    server.once('error', reject)
    server.listen(route.port, listenHost, () => resolve())
    await promise
    servers.push(server)
  }
  return servers
}

if (import.meta.main) {
  const routes = process.argv.slice(2).map(parseRoute)
  if (routes.length === 0) throw new Error('The relay needs at least one route')
  // As PID 1 the relay must exit on its own when Docker stops it.
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => process.exit(0))
  await startRelay(routes)
}
