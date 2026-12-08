import http from 'node:http'
import { randomUUID } from 'node:crypto'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { closeServer, listen } from './llm-gateway.ts'
import { timestamp } from './timing.ts'

export interface HeldCall {
  id: string
  tool: 'send' | 'permission'
  startedAt: number
}

export async function startToolServer() {
  const held = new Map<string, { call: HeldCall; finish: (answer: 'allow' | 'deny') => void }>()
  const peers = new Set<McpServer>()
  let holding = true
  const server = http.createServer(async (req, res) => {
    if (req.url !== '/mcp' || req.method !== 'POST') {
      res.writeHead(405).end()
      return
    }
    const mcp = new McpServer({ name: 'crew-trial-tools', version: '0.0.0' })
    peers.add(mcp)
    const callIds = new Set<string>()
    const result = (text: string) => ({ content: [{ type: 'text' as const, text }] })
    mcp.registerTool('lookup', { description: 'Return fixed trial text', annotations: { readOnlyHint: true } }, () =>
      result('trial lookup result'),
    )
    for (const tool of ['send', 'permission'] as const) {
      mcp.registerTool(
        tool,
        {
          description:
            tool === 'send' ? 'Trial outward action, held for approval' : 'CLI permission callback, held for approval',
          annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
        },
        async () => {
          if (!holding) return result('allow')
          const id = randomUUID()
          callIds.add(id)
          const answer = await new Promise<'allow' | 'deny'>((finish) =>
            held.set(id, { call: { id, tool, startedAt: timestamp() }, finish }),
          )
          held.delete(id)
          callIds.delete(id)
          return result(answer)
        },
      )
    }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    res.once('close', () => {
      for (const id of callIds) {
        held.get(id)?.finish('deny')
        held.delete(id)
      }
      peers.delete(mcp)
      void mcp.close()
    })
    try {
      await mcp.connect(transport)
      await transport.handleRequest(req, res)
    } catch {
      if (!res.headersSent) res.writeHead(500).end()
      else res.destroy()
    }
  })
  const port = await listen(server)
  return {
    port,
    url: `http://127.0.0.1:${port}/mcp`,
    hold: (enabled = true) => {
      holding = enabled
    },
    heldCalls: () => [...held.values()].map(({ call }) => ({ ...call })),
    release(callId: string, answer: 'allow' | 'deny') {
      const pending = held.get(callId)
      if (!pending) throw new Error('Unknown held call')
      held.delete(callId)
      pending.finish(answer)
    },
    async stop() {
      for (const pending of held.values()) pending.finish('deny')
      held.clear()
      await Promise.all([...peers].map((peer) => peer.close()))
      await closeServer(server)
    },
  }
}
