// Test helpers for the Model Gateway tests: a fake vendor upstream, a listening gateway and a small HTTP client.
import http from 'node:http'
import { performance } from 'node:perf_hooks'
import { setTimeout as sleep } from 'node:timers/promises'
import { issueRunToken, type RunTokenClaims } from '@crew/run-token'
import {
  createModelGateway,
  type ModelCallRow,
  type ModelCallTiming,
  type ModelGatewayLogEntry,
  type ModelGatewayOptions,
} from './gateway.ts'

export const tokenSecret = new Uint8Array(32).fill(7)
export const runHeader = 'x-crew-run-token'

export function modelToken(overrides: Partial<RunTokenClaims> = {}, secret: Uint8Array = tokenSecret): string {
  return issueRunToken(secret, {
    crew_id: 'crew_1',
    run_id: 'run_1',
    incarnation: 'inc_1',
    aud: 'model',
    exp: Date.now() + 60_000,
    ...overrides,
  })
}

async function listen(server: http.Server): Promise<string> {
  const { promise, resolve, reject } = Promise.withResolvers<void>()
  server.once('error', reject)
  server.listen(0, '127.0.0.1', () => {
    server.off('error', reject)
    resolve()
  })
  await promise
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('The server has no TCP address')
  return `http://127.0.0.1:${address.port}`
}

async function close(server: http.Server): Promise<void> {
  const { promise, resolve, reject } = Promise.withResolvers<void>()
  server.close((error) => (error ? reject(error) : resolve()))
  server.closeAllConnections()
  await promise
}

export interface UpstreamRequest {
  method: string
  url: string
  headers: http.IncomingHttpHeaders
  rawHeaders: string[]
  body: Buffer
}

export interface FakeUpstream {
  url: string
  requests: UpstreamRequest[]
  close(): Promise<void>
}

/** A fake vendor: records each request with its whole body, then lets `respond` answer it. */
export async function startFakeUpstream(
  respond: (req: UpstreamRequest, res: http.ServerResponse) => void | Promise<void>,
): Promise<FakeUpstream> {
  const requests: UpstreamRequest[] = []
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req as AsyncIterable<Buffer>) chunks.push(chunk)
    const recorded: UpstreamRequest = {
      method: req.method ?? '',
      url: req.url ?? '',
      headers: req.headers,
      rawHeaders: req.rawHeaders,
      body: Buffer.concat(chunks),
    }
    requests.push(recorded)
    await respond(recorded, res)
  })
  const url = await listen(server)
  return { url, requests, close: () => close(server) }
}

export interface TestGateway {
  url: string
  rows: ModelCallRow[]
  logs: ModelGatewayLogEntry[]
  timings: ModelCallTiming[]
  /** Waits until `count` rows have been recorded. */
  waitForRows(count: number): Promise<ModelCallRow[]>
  close(): Promise<void>
}

export async function startGateway(
  upstreamUrl: string,
  options: Partial<ModelGatewayOptions> = {},
): Promise<TestGateway> {
  const rows: ModelCallRow[] = []
  const logs: ModelGatewayLogEntry[] = []
  const timings: ModelCallTiming[] = []
  const { handler } = createModelGateway({
    upstreams: { '/anthropic': { baseUrl: upstreamUrl, provider: 'anthropic' } },
    tokenSecret,
    runHeader,
    sink: { record: (row) => rows.push(row) },
    logger: { log: (entry) => logs.push(entry) },
    onTiming: (timing) => timings.push(timing),
    ...options,
  })
  const server = http.createServer(handler)
  const url = await listen(server)
  return {
    url,
    rows,
    logs,
    timings,
    async waitForRows(count) {
      const deadline = performance.now() + 10_000
      while (rows.length < count) {
        if (performance.now() > deadline) throw new Error(`Expected ${count} call rows, got ${rows.length}`)
        await sleep(5)
      }
      return rows
    },
    close: () => close(server),
  }
}

export interface ClientResponse {
  status: number
  headers: http.IncomingHttpHeaders
  body: Buffer
  /** `performance.now()` when the response headers arrived. */
  headersAt: number
  /** `performance.now()` and contents of each body chunk as it arrived. */
  chunks: { at: number; data: Buffer }[]
}

/** Sends one request and collects the raw response bytes, without decoding any content encoding. */
export async function send(
  url: string,
  init: { method?: string; headers?: http.OutgoingHttpHeaders; body?: string | Buffer; agent?: http.Agent } = {},
): Promise<ClientResponse> {
  const { promise, resolve, reject } = Promise.withResolvers<ClientResponse>()
  const req = http.request(url, { method: init.method ?? 'POST', headers: init.headers, agent: init.agent })
  req.on('error', reject)
  req.on('response', (res) => {
    const headersAt = performance.now()
    const chunks: { at: number; data: Buffer }[] = []
    res.on('data', (data: Buffer) => chunks.push({ at: performance.now(), data }))
    res.on('error', reject)
    res.on('end', () =>
      resolve({
        status: res.statusCode ?? 0,
        headers: res.headers,
        body: Buffer.concat(chunks.map((chunk) => chunk.data)),
        headersAt,
        chunks,
      }),
    )
  })
  req.end(init.body)
  return promise
}

export function messagesRequest(stream: boolean): string {
  return JSON.stringify({
    model: 'claude-sonnet-4-5',
    max_tokens: 64,
    stream,
    messages: [{ role: 'user', content: 'Say hello' }],
    tools: [
      { name: 'mcp__crew__web_fetch', description: 'Fetch a page', input_schema: { type: 'object' } },
      { name: 'mcp__crew__artifact_write', description: 'Write a file', input_schema: { type: 'object' } },
    ],
  })
}

/** A streamed Messages answer in the vendor's documented event format, one string per event. */
export const streamedAnswer = [
  'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","type":"message","role":"assistant","model":"claude-sonnet-4-5","content":[],"stop_reason":null,"usage":{"input_tokens":25,"cache_creation_input_tokens":40,"cache_read_input_tokens":300,"output_tokens":1}}}\n\n',
  'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
  'event: ping\ndata: {"type": "ping"}\n\n',
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hello"}}\n\n',
  'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
  'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":7}}\n\n',
  'event: message_stop\ndata: {"type":"message_stop"}\n\n',
]

/** A non-streamed Messages answer. */
export const jsonAnswer = JSON.stringify({
  id: 'msg_2',
  type: 'message',
  role: 'assistant',
  model: 'claude-sonnet-4-5',
  content: [{ type: 'text', text: 'Hello' }],
  stop_reason: 'end_turn',
  usage: { input_tokens: 12, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 8 },
})
