// HTTP helpers shared by the owner listener and the sandbox listener.
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { ApiErrorCode } from '@crew/contracts'
import { TaskServiceError } from '@crew/task-service'

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
  })
  res.end(text)
}

/** Every error answer of the Crew API: `{ "error": { "code", "message" } }`. */
export function sendError(
  res: ServerResponse,
  status: number,
  code: ApiErrorCode,
  message: string,
  headers: Record<string, string> = {},
): void {
  const text = JSON.stringify({ error: { code, message } })
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    ...headers,
  })
  res.end(text)
}

/** A refusal that becomes an error answer. */
export class HttpError extends Error {
  readonly status: number
  readonly code: ApiErrorCode

  constructor(status: number, code: ApiErrorCode, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

const SERVICE_STATUS: Record<TaskServiceError['code'], [number, ApiErrorCode]> = {
  bad_request: [400, 'bad_request'],
  not_found: [404, 'not_found'],
  conflict: [409, 'conflict'],
}

/** Answers a thrown error: a refusal with its status, a Task Service refusal by its code, anything else 500. */
export function sendFailure(res: ServerResponse, error: unknown): void {
  if (res.headersSent) {
    res.destroy()
    return
  }
  if (error instanceof HttpError) return sendError(res, error.status, error.code, error.message)
  if (error instanceof TaskServiceError) {
    const [status, code] = SERVICE_STATUS[error.code]
    return sendError(res, status, code, error.message)
  }
  sendError(res, 500, 'internal', 'internal error')
}

/** Reads and parses a JSON request body of at most `limit` bytes. */
export async function readJson(req: IncomingMessage, limit: number): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > limit) throw new HttpError(413, 'bad_request', `the request body is larger than ${limit} bytes`)
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
  } catch {
    throw new HttpError(400, 'bad_request', 'the request body is not JSON')
  }
}

/** Listens on host:port and returns the bound port. */
export async function listen(server: Server, host: string, port: number): Promise<number> {
  const { promise, resolve, reject } = Promise.withResolvers<void>()
  server.once('error', reject)
  server.listen(port, host, () => {
    server.off('error', reject)
    resolve()
  })
  await promise
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('the listener has no TCP address')
  return address.port
}

/** Stops accepting connections and ends open ones, event streams included. */
export function closeServer(server: Server): Promise<void> {
  if (!server.listening) return Promise.resolve()
  const { promise, resolve, reject } = Promise.withResolvers<void>()
  server.close((error) => (error ? reject(error) : resolve()))
  server.closeAllConnections()
  return promise
}

/** The URL of a listener as seen from this host. */
export function hostUrl(host: string, port: number): string {
  return `http://${host.includes(':') ? `[${host}]` : host}:${port}`
}
