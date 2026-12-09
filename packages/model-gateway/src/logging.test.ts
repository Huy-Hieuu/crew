import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  modelToken,
  runHeader,
  send,
  startFakeUpstream,
  startGateway,
  type FakeUpstream,
  type TestGateway,
} from './test-support.ts'

describe('Model Gateway logging', () => {
  const authorization = 'Bearer secret-owner-login-4b1d'
  const requestMarker = 'request-body-marker-91f3'
  const responseMarker = 'response-body-marker-c07a'
  let upstream: FakeUpstream
  let gateway: TestGateway

  beforeAll(async () => {
    upstream = await startFakeUpstream((req, res) => {
      const stream = req.url.includes('stream')
      res.writeHead(200, { 'content-type': stream ? 'text/event-stream' : 'application/json' })
      res.end(
        stream
          ? `event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"text":"${responseMarker}"}}\n\n`
          : JSON.stringify({ content: [{ type: 'text', text: responseMarker }], usage: { input_tokens: 1 } }),
      )
    })
    gateway = await startGateway(upstream.url)
  })
  afterAll(async () => {
    await gateway.close()
    await upstream.close()
  })

  it('logs no header value, request body or response body', async () => {
    const token = modelToken()
    const body = JSON.stringify({ model: 'claude-sonnet-4-5', messages: [{ role: 'user', content: requestMarker }] })
    for (const path of ['/anthropic/v1/messages', '/anthropic/v1/messages?stream']) {
      const response = await send(`${gateway.url}${path}`, {
        headers: {
          'content-type': 'application/json',
          authorization,
          cookie: 'session=cookie-9e2a',
          [runHeader]: token,
        },
        body,
      })
      expect(response.body.toString('utf8')).toContain(responseMarker)
    }
    await send(`${gateway.url}/anthropic/v1/messages`, { headers: { authorization }, body })
    await gateway.waitForRows(2)
    // The rejected call is logged synchronously and the two calls after their responses ended.
    expect(gateway.logs.length).toBeGreaterThanOrEqual(3)

    const lines = gateway.logs.map((entry) => JSON.stringify(entry))
    for (const line of lines) {
      for (const secret of [authorization, 'secret-owner-login', requestMarker, responseMarker, token, 'cookie-9e2a'])
        expect(line).not.toContain(secret)
    }
    expect(gateway.logs).toContainEqual(
      expect.objectContaining({ event: 'model_call', run_id: 'run_1', path: '/anthropic/v1/messages', status: 200 }),
    )
    expect(gateway.logs).toContainEqual(expect.objectContaining({ event: 'call_rejected', status: 401, run_id: null }))
  })
})
