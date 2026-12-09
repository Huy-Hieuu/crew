import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  jsonAnswer,
  messagesRequest,
  modelToken,
  runHeader,
  send,
  startFakeUpstream,
  startGateway,
  type FakeUpstream,
  type TestGateway,
} from './test-support.ts'

describe('Model Gateway run token check', () => {
  let upstream: FakeUpstream
  let gateway: TestGateway

  beforeAll(async () => {
    upstream = await startFakeUpstream((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' }).end(jsonAnswer)
    })
    gateway = await startGateway(upstream.url)
  })
  afterAll(async () => {
    await gateway.close()
    await upstream.close()
  })

  const cases: [string, Record<string, string>][] = [
    ['no token', {}],
    ['a bad signature', { [runHeader]: modelToken({}, new Uint8Array(32).fill(9)) }],
    ['an expired token', { [runHeader]: modelToken({ exp: Date.now() - 1 }) }],
    ['a sandbox token', { [runHeader]: modelToken({ aud: 'sandbox' }) }],
    ['a malformed token', { [runHeader]: 'not-a-token' }],
  ]

  it.each(cases)('answers %s with 401 and sends nothing upstream', async (_name, headers) => {
    const response = await send(`${gateway.url}/anthropic/v1/messages`, {
      headers: { 'content-type': 'application/json', authorization: 'Bearer owner-login', ...headers },
      body: messagesRequest(false),
    })
    expect(response.status).toBe(401)
    expect(JSON.parse(response.body.toString('utf8'))).toMatchObject({
      type: 'error',
      error: { type: 'authentication_error' },
    })
    expect(upstream.requests).toHaveLength(0)
    expect(gateway.rows).toHaveLength(0)
  })

  it('forwards a valid model token', async () => {
    const response = await send(`${gateway.url}/anthropic/v1/messages`, {
      headers: { 'content-type': 'application/json', [runHeader]: modelToken() },
      body: messagesRequest(false),
    })
    expect(response.status).toBe(200)
    expect(upstream.requests).toHaveLength(1)
  })
})
