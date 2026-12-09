import { afterEach, describe, expect, it } from 'vitest'
import { PHASE1_TOOLS } from './index.ts'
import { startGateway, type TestGateway } from './test-support.ts'

describe('Tool Gateway tool list', () => {
  let gateway: TestGateway
  afterEach(() => gateway?.close())

  it('offers exactly web_fetch and artifact_write, with JSON Schemas for their arguments', async () => {
    gateway = await startGateway()
    const client = await gateway.connect()
    const { tools } = await client.listTools()

    expect(tools.map((tool) => tool.name).sort()).toEqual(['artifact_write', 'web_fetch'])
    expect(PHASE1_TOOLS.map((tool) => tool.mcpName).sort()).toEqual(['artifact_write', 'web_fetch'])
    for (const tool of tools) expect(tool.name).toMatch(/^[a-zA-Z0-9_-]{1,64}$/)

    const webFetch = tools.find((tool) => tool.name === 'web_fetch')
    expect(webFetch?.inputSchema).toMatchObject({ type: 'object', required: ['url'] })
    expect(Object.keys(webFetch?.inputSchema.properties ?? {})).toEqual(['url'])

    const artifactWrite = tools.find((tool) => tool.name === 'artifact_write')
    expect(artifactWrite?.inputSchema).toMatchObject({ type: 'object' })
    expect([...(artifactWrite?.inputSchema.required ?? [])].sort()).toEqual(['content', 'media_type', 'name'])
  })
})
