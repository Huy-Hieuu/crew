import net from 'node:net'
import { once } from 'node:events'
import { afterEach, expect, it } from 'vitest'
import { parseRoute, startRelay } from './relay.ts'

const servers: net.Server[] = []

afterEach(() => {
  for (const server of servers.splice(0)) server.close()
})

async function listen(server: net.Server): Promise<number> {
  servers.push(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return (server.address() as net.AddressInfo).port
}

it('parses routes and rejects anything but <port>=<host>:<port>', () => {
  expect(parseRoute('4402=host.docker.internal:50402')).toEqual({
    port: 4402,
    host: 'host.docker.internal',
    hostPort: 50402,
  })
  for (const bad of ['4402', '4402=host', '0=host:1', '4402=host:70000', '4402=a b:1', '4402=host:1;rm']) {
    expect(() => parseRoute(bad)).toThrow(/Invalid relay route/)
  }
})

it('pipes a connection on the listen port to its fixed target, in both directions', async () => {
  const echoPort = await listen(net.createServer((socket) => socket.pipe(socket)))
  const relayPort = await listen(net.createServer())
  // Free the probed port, then let the relay take it.
  const probe = servers.pop()
  probe?.close()
  if (probe) await once(probe, 'close')
  const relays = await startRelay([{ port: relayPort, host: '127.0.0.1', hostPort: echoPort }], '127.0.0.1')
  servers.push(...relays)

  const client = net.connect(relayPort, '127.0.0.1')
  await once(client, 'connect')
  client.end('hello relay')
  let received = ''
  for await (const chunk of client) received += String(chunk)
  expect(received).toBe('hello relay')
})
