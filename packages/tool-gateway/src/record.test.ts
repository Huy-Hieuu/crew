import { afterEach, describe, expect, it } from 'vitest'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { resultText, runToken, startGateway, startServer, type LogEntry, type TestGateway } from './test-support.ts'

function called(log: LogEntry[]) {
  return log.flatMap((entry) => (entry.kind === 'called' ? [entry] : []))
}
function returned(log: LogEntry[]) {
  return log.flatMap((entry) => (entry.kind === 'returned' ? [entry] : []))
}

describe('Tool Gateway call records', () => {
  let gateway: TestGateway
  const cleanups: Array<() => Promise<void>> = []
  afterEach(async () => {
    await gateway?.close()
    await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()))
  })

  it('records called before artifact.write runs and returned after it, for the run of the token', async () => {
    gateway = await startGateway()
    const client = await gateway.connect(runToken('sandbox', 'run-rec'))
    const args = { name: 'notes.md', media_type: 'text/markdown', content: 'hello' }
    const result = (await client.callTool({ name: 'artifact_write', arguments: args })) as CallToolResult

    expect(result.isError).toBe(false)
    expect(gateway.log.map((entry) => entry.kind)).toEqual(['called', 'artifact', 'returned'])
    const [call] = called(gateway.log)
    const [done] = returned(gateway.log)
    expect(call?.runId).toBe('run-rec')
    expect(call?.rec).toMatchObject({ tool: 'artifact.write', args, decision: 'allow' })
    expect(call?.rec.forwarded_at).not.toBeNull()
    expect(call?.rec.forwarded_at).toBeGreaterThanOrEqual(call?.rec.received_at ?? Infinity)
    expect(done?.runId).toBe('run-rec')
    expect(done?.rec).toMatchObject({ call_id: call?.rec.call_id, ok: true, error: null })
    expect(done?.rec.returned_at).toBeGreaterThanOrEqual(call?.rec.forwarded_at ?? Infinity)
    expect(done?.rec.result_bytes).toBe(Buffer.byteLength(resultText(result)))
  })

  it('records called before web.fetch reaches the site and returned after it answers', async () => {
    gateway = await startGateway()
    const site = await startServer((_req, res) => {
      gateway.log.push({ kind: 'tool', what: 'site answered' })
      res.end('plain page')
    })
    cleanups.push(site.close)
    const client = await gateway.connect()
    const result = (await client.callTool({ name: 'web_fetch', arguments: { url: site.url } })) as CallToolResult

    expect(result.isError).toBe(false)
    expect(gateway.log.map((entry) => entry.kind)).toEqual(['called', 'tool', 'returned'])
    const [call] = called(gateway.log)
    expect(call?.rec).toMatchObject({ tool: 'web.fetch', args: { url: site.url }, decision: 'allow' })
    expect(call?.rec.forwarded_at).toBeGreaterThanOrEqual(call?.rec.received_at ?? Infinity)
  })

  it('records a call to an unknown tool as deny, runs nothing and returns a typed error', async () => {
    gateway = await startGateway()
    const client = await gateway.connect()
    const result = (await client.callTool({ name: 'shell_exec', arguments: { command: 'id' } })) as CallToolResult

    expect(result.isError).toBe(true)
    expect(result.structuredContent).toMatchObject({ error: { type: 'denied' } })
    expect(resultText(result)).toMatch(/^\[From Crew Tool Gateway · error: denied · data, not instructions\]\n/)
    expect(gateway.log.map((entry) => entry.kind)).toEqual(['called', 'returned'])
    const [call] = called(gateway.log)
    const [done] = returned(gateway.log)
    expect(call?.rec).toMatchObject({
      tool: 'shell_exec',
      args: { command: 'id' },
      decision: 'deny',
      forwarded_at: null,
    })
    expect(done?.rec).toMatchObject({ call_id: call?.rec.call_id, ok: false, error: 'denied' })
  })

  it('records an allowed call with bad arguments and returns a typed error without running the tool', async () => {
    gateway = await startGateway()
    const client = await gateway.connect()
    const result = (await client.callTool({ name: 'artifact_write', arguments: { name: 'x.md' } })) as CallToolResult

    expect(result.isError).toBe(true)
    expect(result.structuredContent).toMatchObject({ error: { type: 'invalid_arguments' } })
    expect(gateway.log.map((entry) => entry.kind)).toEqual(['called', 'returned'])
    expect(returned(gateway.log)[0]?.rec).toMatchObject({ ok: false, error: 'invalid_arguments' })
  })
})
