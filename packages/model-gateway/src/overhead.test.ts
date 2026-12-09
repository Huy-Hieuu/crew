import http from 'node:http'
import { performance } from 'node:perf_hooks'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  jsonAnswer,
  modelToken,
  runHeader,
  send,
  startFakeUpstream,
  startGateway,
  type FakeUpstream,
  type TestGateway,
} from './test-support.ts'

const requests = 200
const warmup = 50
/** Design 6.11 targets 2 ms; the acceptance bound on a shared runner is 5 ms. */
const p95BoundMs = 5

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!
}

describe('Model Gateway overhead', () => {
  let upstream: FakeUpstream
  let gateway: TestGateway
  const directAgent = new http.Agent({ keepAlive: true, maxSockets: 1 })
  const gatewayAgent = new http.Agent({ keepAlive: true, maxSockets: 1 })

  beforeAll(async () => {
    upstream = await startFakeUpstream((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' }).end(jsonAnswer)
    })
    gateway = await startGateway(upstream.url)
  })
  afterAll(async () => {
    directAgent.destroy()
    gatewayAgent.destroy()
    await gateway.close()
    await upstream.close()
  })

  it(`adds under ${p95BoundMs} ms at p95 to the first byte over ${requests} loopback requests`, async () => {
    const token = modelToken()
    const body = '{"model":"claude-haiku-4-5","max_tokens":1,"messages":[{"role":"user","content":"hi"}]}'
    const headers = { 'content-type': 'application/json', authorization: 'Bearer owner-login' }
    const firstByte = async (url: string, agent: http.Agent, extra: Record<string, string>) => {
      const started = performance.now()
      const response = await send(url, { headers: { ...headers, ...extra }, body, agent })
      expect(response.status).toBe(200)
      return response.headersAt - started
    }
    const direct: number[] = []
    const viaGateway: number[] = []
    // Interleave the two paths so both see the same machine load.
    for (let i = 0; i < warmup + requests; i++) {
      const d = await firstByte(`${upstream.url}/v1/messages`, directAgent, {})
      const g = await firstByte(`${gateway.url}/anthropic/v1/messages`, gatewayAgent, { [runHeader]: token })
      if (i < warmup) continue
      direct.push(d)
      viaGateway.push(g)
    }
    await gateway.waitForRows(warmup + requests)
    const own = gateway.timings.slice(warmup).map((timing) => timing.overhead_ms!)

    const addedP50 = percentile(viaGateway, 50) - percentile(direct, 50)
    const addedP95 = percentile(viaGateway, 95) - percentile(direct, 95)
    const report = {
      requests,
      added_first_byte_p50_ms: Number(addedP50.toFixed(3)),
      added_first_byte_p95_ms: Number(addedP95.toFixed(3)),
      direct_first_byte_p50_ms: Number(percentile(direct, 50).toFixed(3)),
      direct_first_byte_p95_ms: Number(percentile(direct, 95).toFixed(3)),
      gateway_first_byte_p50_ms: Number(percentile(viaGateway, 50).toFixed(3)),
      gateway_first_byte_p95_ms: Number(percentile(viaGateway, 95).toFixed(3)),
      gateway_own_overhead_p50_ms: Number(percentile(own, 50).toFixed(3)),
      gateway_own_overhead_p95_ms: Number(percentile(own, 95).toFixed(3)),
    }
    console.log(`Model Gateway overhead: ${JSON.stringify(report)}`)
    expect(addedP95).toBeLessThan(p95BoundMs)
  }, 60_000)
})
