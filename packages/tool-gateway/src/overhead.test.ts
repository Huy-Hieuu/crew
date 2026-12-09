import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { startGateway, type TestGateway } from './test-support.ts'

const targets = JSON.parse(readFileSync(new URL('../../../latency-targets.json', import.meta.url), 'utf8')) as {
  targets: { tool_overhead_ms: { p95: number } }
}
const CALLS = 200

function percentile(sorted: number[], p: number): number {
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] ?? NaN
}

describe('Tool Gateway overhead', () => {
  let gateway: TestGateway
  afterEach(() => gateway?.close())

  it(`keeps p95 of forwarded_at - received_at under the Phase 1 target over ${CALLS} calls`, async () => {
    const target = targets.targets.tool_overhead_ms.p95
    gateway = await startGateway()
    const client = await gateway.connect()
    for (let i = 0; i < CALLS; i++) {
      const result = (await client.callTool({
        name: 'artifact_write',
        arguments: { name: `n${i}.md`, media_type: 'text/markdown', content: 'x' },
      })) as CallToolResult
      expect(result.isError).toBe(false)
    }

    const overheads = gateway.log
      .flatMap((entry) => (entry.kind === 'called' ? [entry.rec] : []))
      .map((rec) => (rec.forwarded_at ?? NaN) - rec.received_at)
      .sort((a, b) => a - b)
    expect(overheads).toHaveLength(CALLS)
    const p50 = percentile(overheads, 50)
    const p95 = percentile(overheads, 95)
    console.log(
      `tool overhead over ${CALLS} calls: p50 ${p50.toFixed(3)} ms, p95 ${p95.toFixed(3)} ms (target ${target} ms)`,
    )
    expect(p95).toBeLessThan(target)
  }, 60_000)
})
