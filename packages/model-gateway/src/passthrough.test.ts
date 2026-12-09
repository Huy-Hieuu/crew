import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  messagesRequest,
  modelToken,
  runHeader,
  send,
  startFakeUpstream,
  startGateway,
  type FakeUpstream,
  type TestGateway,
} from './test-support.ts'

describe('Model Gateway pass-through lane', () => {
  let upstream: FakeUpstream
  let gateway: TestGateway
  const vendorError = JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: 'Slow down' } })

  beforeAll(async () => {
    upstream = await startFakeUpstream((req, res) => {
      if (req.url.startsWith('/base/v1/limited')) {
        res.writeHead(429, 'Too Many Requests', { 'content-type': 'application/json', 'retry-after': '7' })
        res.end(vendorError)
        return
      }
      res.writeHead(200, { 'content-type': 'application/json', 'x-vendor': 'kept' }).end('{"ok":true}')
    })
    gateway = await startGateway(`${upstream.url}/base`)
  })
  afterAll(async () => {
    await gateway.close()
    await upstream.close()
  })

  it('forwards the method, path, query, body and login headers, and strips the run token header', async () => {
    const body = messagesRequest(true)
    const response = await send(`${gateway.url}/anthropic/v1/messages?beta=true`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer owner-subscription-login',
        'x-api-key': 'owner-key',
        cookie: 'a=1; b=2',
        'anthropic-version': '2023-06-01',
        [runHeader]: modelToken(),
      },
      body,
    })
    expect(response.status).toBe(200)
    expect(response.headers['x-vendor']).toBe('kept')
    expect(upstream.requests).toHaveLength(1)
    const [received] = upstream.requests
    expect(received!.method).toBe('POST')
    expect(received!.url).toBe('/base/v1/messages?beta=true')
    expect(received!.body.toString('utf8')).toBe(body)
    expect(received!.headers.authorization).toBe('Bearer owner-subscription-login')
    expect(received!.headers['x-api-key']).toBe('owner-key')
    expect(received!.headers.cookie).toBe('a=1; b=2')
    expect(received!.headers['anthropic-version']).toBe('2023-06-01')
    expect(received!.headers.host).toBe(new URL(upstream.url).host)
    expect(received!.headers[runHeader]).toBeUndefined()
    expect(received!.rawHeaders.map((name) => name.toLowerCase())).not.toContain(runHeader)
  })

  it('forwards a GET without a body', async () => {
    const response = await send(`${gateway.url}/anthropic/v1/models`, {
      method: 'GET',
      headers: { authorization: 'Bearer owner-subscription-login', [runHeader]: modelToken() },
    })
    expect(response.status).toBe(200)
    const received = upstream.requests.at(-1)!
    expect(received.method).toBe('GET')
    expect(received.url).toBe('/base/v1/models')
    expect(received.body).toHaveLength(0)
  })

  it('passes a vendor error to the client unchanged', async () => {
    const response = await send(`${gateway.url}/anthropic/v1/limited`, {
      headers: { 'content-type': 'application/json', [runHeader]: modelToken() },
      body: messagesRequest(false),
    })
    expect(response.status).toBe(429)
    expect(response.headers['retry-after']).toBe('7')
    expect(response.body.toString('utf8')).toBe(vendorError)
  })

  it('answers 404 for a path no upstream serves, without calling a vendor', async () => {
    const before = upstream.requests.length
    const response = await send(`${gateway.url}/anthropicx/v1/messages`, {
      headers: { [runHeader]: modelToken() },
      body: '{}',
    })
    expect(response.status).toBe(404)
    expect(upstream.requests).toHaveLength(before)
  })
})
