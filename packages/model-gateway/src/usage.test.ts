import http from 'node:http'
import { brotliCompressSync, gzipSync } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createUsageObserver, usageFromEventStream, usageFromJson } from './pass-through/usage.ts'
import {
  jsonAnswer,
  messagesRequest,
  modelToken,
  runHeader,
  send,
  startFakeUpstream,
  startGateway,
  streamedAnswer,
  type FakeUpstream,
  type TestGateway,
} from './test-support.ts'

const streamedUsage = { input_tokens: 25, output_tokens: 7, cache_read_tokens: 300, cache_write_tokens: 40 }
const jsonUsage = { input_tokens: 12, output_tokens: 5, cache_read_tokens: 100, cache_write_tokens: 8 }
const offeredTools = ['mcp__crew__web_fetch', 'mcp__crew__artifact_write']

describe('usage parser', () => {
  it('reads message_start and the cumulative message_delta counts of a stream', () => {
    expect(usageFromEventStream(streamedAnswer.join(''))).toEqual(streamedUsage)
  })

  it('reads a stream split at every byte with CRLF line ends', () => {
    const bytes = Buffer.from(streamedAnswer.join('').replace(/\n/g, '\r\n'), 'utf8')
    const observer = createUsageObserver('text/event-stream; charset=utf-8')
    for (let i = 0; i < bytes.length; i++) observer.write(bytes.subarray(i, i + 1))
    expect(observer.end()).toEqual(streamedUsage)
  })

  it('takes later cumulative input and cache counts from message_delta', () => {
    const text =
      streamedAnswer[0] +
      'event: message_delta\ndata: {"type":"message_delta","delta":{},"usage":{"input_tokens":30,"cache_read_input_tokens":310,"output_tokens":9}}\n\n'
    expect(usageFromEventStream(text)).toEqual({
      input_tokens: 30,
      output_tokens: 9,
      cache_read_tokens: 310,
      cache_write_tokens: 40,
    })
  })

  it('reads a JSON body and gives zero for an error body', () => {
    expect(usageFromJson(JSON.parse(jsonAnswer))).toEqual(jsonUsage)
    expect(usageFromJson({ type: 'error', error: { type: 'overloaded_error' } })).toEqual({
      input_tokens: 0,
      output_tokens: 0,
      cache_read_tokens: 0,
      cache_write_tokens: 0,
    })
  })

  it('reports the usage seen so far for a stream that never ended', () => {
    const observer = createUsageObserver('text/event-stream')
    observer.write(Buffer.from(streamedAnswer[0]!, 'utf8'))
    expect(observer.current()).toEqual({ ...streamedUsage, output_tokens: 1 })
  })
})

describe('Model Gateway call records', () => {
  let upstream: FakeUpstream
  let gateway: TestGateway
  const held = new Set<http.ServerResponse>()

  beforeAll(async () => {
    upstream = await startFakeUpstream((req, res) => {
      switch (req.url) {
        case '/v1/messages?stream':
          res.writeHead(200, { 'content-type': 'text/event-stream' })
          for (const event of streamedAnswer) res.write(event)
          res.end()
          return
        case '/v1/messages?gzip':
          res.writeHead(200, { 'content-type': 'text/event-stream', 'content-encoding': 'gzip' })
          res.end(gzipSync(streamedAnswer.join('')))
          return
        case '/v1/messages?br':
          res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'br' })
          res.end(brotliCompressSync(jsonAnswer))
          return
        case '/v1/messages?json':
          res.writeHead(200, { 'content-type': 'application/json' }).end(jsonAnswer)
          return
        case '/v1/messages?error':
          res.writeHead(529, { 'content-type': 'application/json' })
          res.end('{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}')
          return
        case '/v1/messages?hold':
          res.writeHead(200, { 'content-type': 'text/event-stream' })
          res.write(streamedAnswer[0])
          held.add(res)
          return
        default:
          res.writeHead(404).end()
      }
    })
    gateway = await startGateway(upstream.url)
  })
  afterAll(async () => {
    for (const res of held) res.destroy()
    await gateway.close()
    await upstream.close()
  })

  async function call(query: string, stream: boolean) {
    const before = gateway.rows.length
    const response = await send(`${gateway.url}/anthropic/v1/messages?${query}`, {
      headers: { 'content-type': 'application/json', [runHeader]: modelToken() },
      body: messagesRequest(stream),
    })
    const rows = await gateway.waitForRows(before + 1)
    return { response, row: rows[before]! }
  }

  it('records a streamed answer', async () => {
    const { response, row } = await call('stream', true)
    expect(response.status).toBe(200)
    expect(row).toEqual({
      crew_id: 'crew_1',
      run_id: 'run_1',
      started_at: expect.any(Number),
      ended_at: expect.any(Number),
      capability: 'chat',
      provider: 'anthropic',
      model: 'claude-sonnet-4-5',
      status: 200,
      ...streamedUsage,
      cost_usd: null,
      cache_hit: false,
      offered_tools: offeredTools,
    })
    expect(row.ended_at).toBeGreaterThanOrEqual(row.started_at)
  })

  it('records a JSON answer', async () => {
    const { row } = await call('json', false)
    expect(row).toMatchObject({ provider: 'anthropic', model: 'claude-sonnet-4-5', status: 200, ...jsonUsage })
    expect(row.offered_tools).toEqual(offeredTools)
  })

  it('observes compressed answers while forwarding the compressed bytes unchanged', async () => {
    const gzip = await call('gzip', true)
    expect(gzip.response.headers['content-encoding']).toBe('gzip')
    expect(gzip.response.body.equals(gzipSync(streamedAnswer.join('')))).toBe(true)
    expect(gzip.row).toMatchObject({ status: 200, ...streamedUsage })

    const br = await call('br', false)
    expect(br.response.headers['content-encoding']).toBe('br')
    expect(br.response.body.equals(brotliCompressSync(jsonAnswer))).toBe(true)
    expect(br.row).toMatchObject({ status: 200, ...jsonUsage })
  })

  it('records an upstream error with its status and zero tokens', async () => {
    const { response, row } = await call('error', false)
    expect(response.status).toBe(529)
    expect(row).toMatchObject({
      status: 529,
      model: 'claude-sonnet-4-5',
      input_tokens: 0,
      output_tokens: 0,
      cache_read_tokens: 0,
      cache_write_tokens: 0,
    })
  })

  it('records what is known when the client leaves mid-stream', async () => {
    const before = gateway.rows.length
    const { promise, resolve, reject } = Promise.withResolvers<void>()
    const req = http.request(`${gateway.url}/anthropic/v1/messages?hold`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [runHeader]: modelToken() },
    })
    req.on('error', () => resolve())
    req.on('response', (res) => {
      res.once('data', () => {
        req.destroy()
        resolve()
      })
      res.on('error', () => resolve())
    })
    req.on('timeout', reject)
    req.end(messagesRequest(true))
    await promise
    const rows = await gateway.waitForRows(before + 1)
    expect(rows[before]).toMatchObject({ status: 200, model: 'claude-sonnet-4-5', ...streamedUsage, output_tokens: 1 })
    expect(gateway.logs.at(-1)).toMatchObject({ event: 'model_call', outcome: 'client_aborted' })
  })

  it('records 502 when the vendor cannot be reached', async () => {
    const closed = await startFakeUpstream(() => undefined)
    const unreachable = closed.url
    await closed.close()
    const lonely = await startGateway(unreachable)
    try {
      const response = await send(`${lonely.url}/anthropic/v1/messages`, {
        headers: { 'content-type': 'application/json', [runHeader]: modelToken() },
        body: messagesRequest(false),
      })
      expect(response.status).toBe(502)
      const [row] = await lonely.waitForRows(1)
      expect(row).toMatchObject({ status: 502, input_tokens: 0, output_tokens: 0 })
    } finally {
      await lonely.close()
    }
  })
})
