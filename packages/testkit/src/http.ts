import type http from 'node:http'

/** Listens on loopback and returns the bound port. */
export async function listen(server: http.Server, port: number): Promise<number> {
  const { promise, resolve, reject } = Promise.withResolvers<void>()
  server.once('error', reject)
  server.listen(port, '127.0.0.1', () => {
    server.off('error', reject)
    resolve()
  })
  await promise
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('The server has no TCP address')
  return address.port
}

/** Stops accepting connections and drops open ones, so tests never hang on keep-alive sockets. */
export async function closeServer(server: http.Server): Promise<void> {
  const { promise, resolve, reject } = Promise.withResolvers<void>()
  server.close((error) => (error ? reject(error) : resolve()))
  server.closeAllConnections()
  await promise
}
