import { performance } from 'node:perf_hooks'
import { setTimeout as sleep } from 'node:timers/promises'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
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

describe('Model Gateway streaming', () => {
  let upstream: FakeUpstream
  let gateway: TestGateway
  let restSentAt = 0

  beforeAll(async () => {
    upstream = await startFakeUpstream(async (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      res.write(streamedAnswer[0])
      await sleep(500)
      restSentAt = performance.now()
      res.end(streamedAnswer.slice(1).join(''))
    })
    gateway = await startGateway(upstream.url)
  })
  afterAll(async () => {
    await gateway.close()
    await upstream.close()
  })

  it('delivers the first event before the vendor sends the rest', async () => {
    const response = await send(`${gateway.url}/anthropic/v1/messages`, {
      headers: { 'content-type': 'application/json', [runHeader]: modelToken() },
      body: messagesRequest(true),
    })
    expect(response.status).toBe(200)
    const [first] = response.chunks
    expect(first!.data.toString('utf8')).toBe(streamedAnswer[0])
    expect(first!.at).toBeLessThan(restSentAt)
    expect(response.body.toString('utf8')).toBe(streamedAnswer.join(''))
  })
})
