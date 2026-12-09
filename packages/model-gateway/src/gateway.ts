// The Model Gateway (design 6.11): the only way to a model-like call.
// Phase 1 has the pass-through lane only; each lane lives in its own folder, and the routed lane joins in Phase 4.
import type { IncomingMessage, ServerResponse } from 'node:http'
import { performance } from 'node:perf_hooks'
import { verifyRunToken } from '@crew/run-token'
import { createUpstreamAgents, forwardPassThrough, type PassThroughCall } from './pass-through/forward.ts'

/** One row per model call, matching `$defs/model_call` of the contracts on the pass-through lane. */
export interface ModelCallRow {
  crew_id: string
  run_id: string
  /** Epoch milliseconds when the request arrived at the gateway. */
  started_at: number
  /** Epoch milliseconds when the response ended, failed or was abandoned. */
  ended_at: number
  capability: 'chat'
  provider: string
  model: string | null
  status: number
  input_tokens: number
  output_tokens: number
  cache_read_tokens: number
  cache_write_tokens: number
  cost_usd: null
  cache_hit: false
  offered_tools: string[]
}

export interface CallSink {
  record(row: ModelCallRow): void
}

export type ModelCallOutcome = PassThroughCall['outcome']

/** A log entry: the run id, the path, the status, the model and the timings, never a header value or a body. */
export interface ModelGatewayLogEntry {
  event: 'model_call' | 'call_rejected' | 'sink_failed'
  run_id: string | null
  /** The request path without its query. */
  path: string
  status: number
  model: string | null
  outcome: ModelCallOutcome | 'unauthorized' | 'no_upstream' | null
  /** Request arrival to the upstream request handed to the HTTP client. */
  overhead_ms: number | null
  /** Request arrival to the vendor's response headers. */
  first_byte_ms: number | null
  /** Request arrival to the end of the response. */
  duration_ms: number
}

export interface ModelGatewayLogger {
  log(entry: ModelGatewayLogEntry): void
}

/** The gateway's own timings for one forwarded call, all measured from request arrival on a monotonic clock. */
export interface ModelCallTiming {
  run_id: string
  path: string
  /** The time the gateway adds before the vendor sees the request: arrival to upstream request written. */
  overhead_ms: number | null
  first_byte_ms: number | null
  duration_ms: number
}

export interface ModelGatewayOptions {
  /** Path prefix to vendor, for example `{ '/anthropic': { baseUrl: 'https://api.anthropic.com', provider: 'anthropic' } }`. */
  upstreams: Record<string, { baseUrl: string; provider: string }>
  tokenSecret: Uint8Array
  /** The request header that carries the model run token; the product uses `x-crew-run-token`. */
  runHeader: string
  sink: CallSink
  /** Epoch milliseconds for `started_at` and `ended_at`. */
  now?: () => number
  /** Defaults to one JSON line per entry on standard output. */
  logger?: ModelGatewayLogger
  /** Called after each forwarded call ends, off the hot path. */
  onTiming?: (timing: ModelCallTiming) => void
}

interface Upstream {
  prefix: string
  origin: URL
  basePath: string
  provider: string
}

const consoleLogger: ModelGatewayLogger = {
  log: (entry) => console.info(JSON.stringify({ component: 'model-gateway', ...entry })),
}

function parseUpstreams(upstreams: ModelGatewayOptions['upstreams']): Upstream[] {
  return Object.entries(upstreams)
    .map(([prefix, { baseUrl, provider }]) => {
      const origin = new URL(baseUrl)
      if (!/^\/[A-Za-z0-9._~-]+(\/[A-Za-z0-9._~-]+)*$/.test(prefix))
        throw new Error(`Model Gateway upstream prefix ${JSON.stringify(prefix)} must look like /name`)
      if (
        (origin.protocol !== 'http:' && origin.protocol !== 'https:') ||
        origin.username ||
        origin.password ||
        origin.search ||
        origin.hash
      )
        throw new Error(`Model Gateway upstream ${prefix} needs a plain http or https base URL`)
      return { prefix, origin, basePath: origin.pathname.replace(/\/$/, ''), provider }
    })
    .sort((a, b) => b.prefix.length - a.prefix.length)
}

/** Finds the upstream whose prefix starts the request target, and the vendor path with the rest appended. */
function route(upstreams: Upstream[], target: string): { upstream: Upstream; path: string } | null {
  for (const upstream of upstreams) {
    if (!target.startsWith(upstream.prefix)) continue
    const rest = target.slice(upstream.prefix.length)
    if (rest !== '' && rest[0] !== '/' && rest[0] !== '?') continue
    const path = upstream.basePath + (rest[0] === '/' ? rest : `/${rest}`)
    return { upstream, path }
  }
  return null
}

function reject(res: ServerResponse, status: number, type: string, message: string): void {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ type: 'error', error: { type, message } }))
}

export function createModelGateway(opts: ModelGatewayOptions): {
  handler: (req: IncomingMessage, res: ServerResponse) => void
} {
  const upstreams = parseUpstreams(opts.upstreams)
  const runHeader = opts.runHeader.toLowerCase()
  const stripHeaders: ReadonlySet<string> = new Set([runHeader])
  const now = opts.now ?? Date.now
  const logger = opts.logger ?? consoleLogger
  const { onTiming, sink, tokenSecret } = opts
  const agents = createUpstreamAgents()

  const handler = (req: IncomingMessage, res: ServerResponse): void => {
    const arrivedAt = performance.now()
    const startedAt = now()
    const target = req.url ?? '/'
    const queryAt = target.indexOf('?')
    const path = queryAt < 0 ? target : target.slice(0, queryAt)

    const rejectCall = (status: number, outcome: 'unauthorized' | 'no_upstream', type: string, message: string) => {
      req.resume()
      reject(res, status, type, message)
      logger.log({
        event: 'call_rejected',
        run_id: null,
        path,
        status,
        model: null,
        outcome,
        overhead_ms: null,
        first_byte_ms: null,
        duration_ms: performance.now() - arrivedAt,
      })
    }

    // The run token is checked before anything is sent upstream.
    const token = req.headers[runHeader]
    const verification =
      typeof token === 'string' ? verifyRunToken(tokenSecret, token, { aud: 'model', now: startedAt }) : null
    if (!verification?.ok) {
      rejectCall(401, 'unauthorized', 'authentication_error', 'A valid run token is required')
      return
    }
    const { crew_id, run_id } = verification.claims

    const match = target.startsWith('/') ? route(upstreams, target) : null
    if (!match) {
      rejectCall(404, 'no_upstream', 'not_found_error', 'No model vendor is configured for this path')
      return
    }
    const { upstream } = match

    forwardPassThrough(
      req,
      res,
      {
        origin: upstream.origin,
        path: match.path,
        agent: upstream.origin.protocol === 'https:' ? agents.https : agents.http,
      },
      stripHeaders,
      (call) => {
        const endedAt = now()
        const endedAtMono = performance.now()
        // The record, the log line and the timing hook run after the response, off the hot path.
        setImmediate(() => {
          const timing: ModelCallTiming = {
            run_id,
            path,
            overhead_ms: call.upstream_request_at === null ? null : call.upstream_request_at - arrivedAt,
            first_byte_ms: call.first_byte_at === null ? null : call.first_byte_at - arrivedAt,
            duration_ms: endedAtMono - arrivedAt,
          }
          logger.log({ event: 'model_call', status: call.status, model: call.model, outcome: call.outcome, ...timing })
          try {
            sink.record({
              crew_id,
              run_id,
              started_at: startedAt,
              ended_at: endedAt,
              capability: 'chat',
              provider: upstream.provider,
              model: call.model,
              status: call.status,
              ...call.usage,
              cost_usd: null,
              cache_hit: false,
              offered_tools: call.offered_tools,
            })
          } catch {
            logger.log({
              event: 'sink_failed',
              status: call.status,
              model: call.model,
              outcome: call.outcome,
              ...timing,
            })
          }
          onTiming?.(timing)
        })
      },
    )
  }
  return { handler }
}
