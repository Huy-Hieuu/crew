// The pass-through lane of the Model Gateway: forwards one CLI model call to the vendor unchanged,
// with the owner's login untouched, and streams the answer back byte for byte while a copy is observed for usage.
import http from 'node:http'
import https from 'node:https'
import { performance } from 'node:perf_hooks'
import { PassThrough, type Transform } from 'node:stream'
import { createBrotliDecompress, createUnzip } from 'node:zlib'
import { createUsageObserver, zeroUsage, type TokenUsage, type UsageObserver } from './usage.ts'

/** Headers that belong to one connection and are never forwarded (RFC 9110 section 7.6.1). */
const hopByHop: Record<string, true> = {
  connection: true,
  'keep-alive': true,
  'proxy-connection': true,
  'proxy-authenticate': true,
  'proxy-authorization': true,
  te: true,
  trailer: true,
  'transfer-encoding': true,
  upgrade: true,
}

/** A request body larger than this is still forwarded, but not read for the model and tool names. */
const maxObservedRequestBytes = 32 * 1024 * 1024

export type PassThroughOutcome = 'completed' | 'upstream_error' | 'client_aborted'

/** What one forwarded call is known to have been, once the response has ended or failed. */
export interface PassThroughCall {
  outcome: PassThroughOutcome
  /** The vendor's status, 502 when the vendor could not be reached, 499 when the client left before an answer. */
  status: number
  model: string | null
  offered_tools: string[]
  usage: TokenUsage
  /** `performance.now()` when the upstream request headers were handed to the HTTP client. */
  upstream_request_at: number | null
  /** `performance.now()` when the vendor's response headers arrived. */
  first_byte_at: number | null
}

export interface PassThroughTarget {
  /** The vendor's origin; only protocol, host and port are used. */
  origin: URL
  /** The request target sent to the vendor, path and query, kept as the client sent it. */
  path: string
  agent: http.Agent
}

/** Keep-alive agents shared by every call of one gateway, so a run's next call reuses its TLS connection. */
export function createUpstreamAgents(): { http: http.Agent; https: https.Agent } {
  const options = { keepAlive: true, scheduling: 'lifo' as const }
  return { http: new http.Agent(options), https: new https.Agent(options) }
}

/** The request headers to forward, as raw name and value pairs: hop-by-hop and the stripped names removed, Host set to the vendor. */
function forwardedRequestHeaders(raw: string[], strip: ReadonlySet<string>, host: string): string[] {
  const connectionNamed = connectionTokens(raw)
  const out: string[] = []
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const name = raw[i]!.toLowerCase()
    if (name === 'host' || hopByHop[name] === true || strip.has(name) || connectionNamed.has(name)) continue
    out.push(raw[i]!, raw[i + 1]!)
  }
  out.push('Host', host)
  return out
}

function forwardedResponseHeaders(raw: string[]): string[] {
  const connectionNamed = connectionTokens(raw)
  const out: string[] = []
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const name = raw[i]!.toLowerCase()
    if (hopByHop[name] === true || connectionNamed.has(name)) continue
    out.push(raw[i]!, raw[i + 1]!)
  }
  return out
}

/** Header names listed in `Connection`, which are hop-by-hop for this connection only. */
function connectionTokens(raw: string[]): Set<string> {
  const names = new Set<string>()
  for (let i = 0; i + 1 < raw.length; i += 2) {
    if (raw[i]!.toLowerCase() !== 'connection') continue
    for (const token of raw[i + 1]!.split(',')) names.add(token.trim().toLowerCase())
  }
  return names
}

/** Reads the model and the offered tool names from a copy of the request body. */
function readRequestBody(body: Buffer): { model: string | null; offered_tools: string[] } {
  let parsed: unknown
  try {
    parsed = JSON.parse(body.toString('utf8'))
  } catch {
    return { model: null, offered_tools: [] }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return { model: null, offered_tools: [] }
  const model = 'model' in parsed && typeof parsed.model === 'string' ? parsed.model : null
  const offered_tools: string[] = []
  if ('tools' in parsed && Array.isArray(parsed.tools)) {
    for (const tool of parsed.tools as unknown[]) {
      if (typeof tool === 'object' && tool !== null && 'name' in tool && typeof tool.name === 'string')
        offered_tools.push(tool.name)
    }
  }
  return { model, offered_tools }
}

/** A decoder for the observed copy only; the forwarded bytes keep the vendor's content encoding. */
function observedDecoder(encoding: string | undefined): Transform {
  switch (encoding?.trim().toLowerCase()) {
    case 'br':
      return createBrotliDecompress()
    case 'gzip':
    case 'x-gzip':
    case 'deflate':
      return createUnzip()
    default:
      return new PassThrough()
  }
}

/**
 * Forwards `req` to `target` and streams the answer to `res`.
 * `onDone` is called exactly once, after the response has ended, failed or been abandoned by the client.
 */
export function forwardPassThrough(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  target: PassThroughTarget,
  stripHeaders: ReadonlySet<string>,
  onDone: (call: PassThroughCall) => void,
): void {
  const call: PassThroughCall = {
    outcome: 'completed',
    status: 499,
    model: null,
    offered_tools: [],
    usage: zeroUsage(),
    upstream_request_at: null,
    first_byte_at: null,
  }
  let observer: UsageObserver | null = null
  let observerDone: Promise<void> = Promise.resolve()
  let done = false
  const finish = (outcome: PassThroughOutcome) => {
    if (done) return
    done = true
    call.outcome = outcome
    if (outcome === 'completed') {
      void observerDone.then(() => onDone(call))
    } else {
      if (observer) call.usage = observer.current()
      onDone(call)
    }
  }

  const { origin } = target
  const outbound = (origin.protocol === 'https:' ? https : http).request({
    protocol: origin.protocol,
    hostname: origin.hostname.replace(/^\[(.*)\]$/, '$1'),
    port: origin.port,
    method: req.method,
    path: target.path,
    headers: forwardedRequestHeaders(req.rawHeaders, stripHeaders, origin.host),
    agent: target.agent,
  })
  outbound.flushHeaders()
  call.upstream_request_at = performance.now()

  // The body goes upstream as it arrives; a copy is kept only to read the model and the tool names.
  const bodyCopy: Buffer[] = []
  let bodySize = 0
  req.on('data', (chunk: Buffer) => {
    bodySize += chunk.length
    if (bodySize <= maxObservedRequestBytes) bodyCopy.push(chunk)
    else bodyCopy.length = 0
  })
  req.on('end', () => {
    if (bodySize <= maxObservedRequestBytes) Object.assign(call, readRequestBody(Buffer.concat(bodyCopy)))
    bodyCopy.length = 0
  })
  req.pipe(outbound)

  outbound.on('response', (upstream) => {
    call.first_byte_at = performance.now()
    call.status = upstream.statusCode ?? 502
    res.writeHead(call.status, upstream.statusMessage, forwardedResponseHeaders(upstream.rawHeaders))
    res.flushHeaders()

    const usageObserver = createUsageObserver(upstream.headers['content-type'] ?? '')
    observer = usageObserver
    const decoded = observedDecoder(upstream.headers['content-encoding'])
    const decodedEnd = Promise.withResolvers<void>()
    observerDone = decodedEnd.promise
    decoded.on('data', (chunk: Buffer) => usageObserver.write(chunk))
    decoded.on('end', () => {
      call.usage = usageObserver.end()
      decodedEnd.resolve()
    })
    // A body that cannot be decoded only loses its usage; the client still gets every byte.
    decoded.on('error', () => {
      upstream.unpipe(decoded)
      call.usage = usageObserver.current()
      decodedEnd.resolve()
    })
    decoded.on('close', () => decodedEnd.resolve())

    upstream.on('error', () => {
      decoded.destroy()
      res.destroy()
      finish('upstream_error')
    })
    res.on('finish', () => finish('completed'))
    upstream.pipe(res)
    upstream.pipe(decoded)
  })

  outbound.on('error', () => {
    if (done) return
    if (!res.headersSent) {
      call.status = 502
      res.writeHead(502, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          type: 'error',
          error: { type: 'api_error', message: 'The model vendor could not be reached' },
        }),
      )
      finish('upstream_error')
    } else {
      res.destroy()
      finish('upstream_error')
    }
  })

  res.on('close', () => {
    if (res.writableFinished) return
    outbound.destroy()
    finish('client_aborted')
  })
}
