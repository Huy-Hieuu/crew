import { afterEach, describe, expect, it } from 'vitest'
import { issueRunToken } from '@crew/run-token'
import { runToken, startGateway, tokenSecret, type TestGateway } from './test-support.ts'

const initialize = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'auth-test', version: '0' } },
}
const callArtifactWrite = {
  jsonrpc: '2.0',
  id: 2,
  method: 'tools/call',
  params: { name: 'artifact_write', arguments: { name: 'a.md', media_type: 'text/markdown', content: 'x' } },
}

function post(url: string, body: unknown, authorization?: string): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(authorization === undefined ? {} : { authorization }),
    },
    body: JSON.stringify(body),
  })
}

describe('Tool Gateway run token check', () => {
  let gateway: TestGateway
  afterEach(() => gateway?.close())

  const refused: Array<[string, string | undefined]> = [
    ['no token', undefined],
    ['a malformed token', 'Bearer not-a-token'],
    ['a token signed with another secret', `Bearer ${runToken('sandbox', 'run-1', new Uint8Array(32).fill(9))}`],
    ['a token with aud model', `Bearer ${runToken('model')}`],
    [
      'an expired token',
      `Bearer ${issueRunToken(tokenSecret, { crew_id: 'c', run_id: 'r', incarnation: 'i', aud: 'sandbox', exp: Date.now() - 1 })}`,
    ],
    ['a token without the Bearer scheme', runToken()],
  ]

  it.each(refused)('refuses %s with 401 and records nothing', async (_name, authorization) => {
    gateway = await startGateway()
    for (const body of [initialize, callArtifactWrite]) {
      const response = await post(gateway.url, body, authorization)
      expect(response.status).toBe(401)
      expect(await response.json()).toMatchObject({ error: 'unauthorized' })
    }
    expect(gateway.log).toEqual([])
  })

  it('refuses an MCP client that holds a model token, and records nothing', async () => {
    gateway = await startGateway()
    await expect(gateway.connect(runToken('model'))).rejects.toThrow()
    expect(gateway.log).toEqual([])
  })

  it('accepts a sandbox token', async () => {
    gateway = await startGateway()
    const response = await post(gateway.url, initialize, `Bearer ${runToken()}`)
    expect(response.status).toBe(200)
    const client = await gateway.connect()
    expect((await client.listTools()).tools).toHaveLength(2)
  })
})
