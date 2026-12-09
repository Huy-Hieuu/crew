// Runs the real Claude Code CLI with the owner's login, only with CREW_LIVE=1.
// The base URL stays at the vendor default; a local stand-in plays the Tool Gateway's MCP endpoint.
// CREW_CLAUDE_CONFIG_DIR names the login directory (default ~/.claude); this test never reads it, only the CLI does.
import { once } from 'node:events'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtemp, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import type { RunEvent } from '@crew/contracts'
import { describe, expect, test } from 'vitest'
import { runSpec } from '../test/run-spec.ts'
import { createClaudeCodeBackend } from './backend.ts'

const live = process.env.CREW_LIVE === '1'
if (!live) console.log('SKIP claude.live.test.ts: set CREW_LIVE=1 on a machine with the owner Claude Code login')

const bearer = 'live-stand-in-sandbox-token'

/** A minimal MCP server over streamable HTTP with JSON responses, offering web_fetch and artifact_write. */
async function startToolStandIn() {
  const artifacts: string[] = []
  const tools = [
    {
      name: 'web_fetch',
      description: 'Fetch a web page and return its text',
      inputSchema: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] },
    },
    {
      name: 'artifact_write',
      description: 'Save an artifact of the task',
      inputSchema: {
        type: 'object',
        properties: { name: { type: 'string' }, media_type: { type: 'string' }, content: { type: 'string' } },
        required: ['name', 'media_type', 'content'],
      },
    },
  ]
  const server = http.createServer(async (req, res) => {
    if (req.url !== '/mcp' || req.method !== 'POST') return void res.writeHead(405).end()
    if (req.headers.authorization !== `Bearer ${bearer}`) return void res.writeHead(401).end()
    let body = ''
    for await (const chunk of req) body += String(chunk)
    const message = JSON.parse(body) as { id?: number | string; method: string; params?: Record<string, unknown> }
    if (message.id === undefined) return void res.writeHead(202).end()
    let result: unknown
    if (message.method === 'initialize') {
      result = {
        protocolVersion: message.params?.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'crew', version: '0.0.0' },
      }
    } else if (message.method === 'tools/list') {
      result = { tools }
    } else if (message.method === 'tools/call') {
      const name = message.params?.name
      if (name === 'artifact_write') artifacts.push(JSON.stringify(message.params?.arguments))
      const text = name === 'artifact_write' ? 'Saved' : 'Refused: no web access in this test'
      result = { content: [{ type: 'text', text }], isError: name !== 'artifact_write' }
    } else {
      result = {}
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address() as AddressInfo
  return { url: `http://127.0.0.1:${port}`, artifacts, close: () => server.close() }
}

describe.skipIf(!live)('Claude Code with the owner login', () => {
  test('a short brief completes with completed and a non-zero usage', { timeout: 300_000 }, async () => {
    const tools = await startToolStandIn()
    const workspace = await mkdtemp(join(tmpdir(), 'crew-claude-live-'))
    try {
      const backend = createClaudeCodeBackend({
        configDir: process.env.CREW_CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'),
        modelGatewayUrl: null,
        toolGatewayUrl: tools.url,
        runToken: bearer,
      })
      const run = runSpec({
        workspace_path: workspace,
        max_turns: 4,
        model: process.env.CREW_LIVE_MODEL ?? 'claude-sonnet-4-6',
        brief: {
          title: 'Say hello',
          intent: 'Write a one-line greeting document.',
          spec: 'Store a Markdown document named hello.md whose content is one short greeting line.',
          inputs: [],
          done_when: [{ check: 'artifact_exists', name: 'hello.md' }],
          authority: { tools: ['artifact.write'], token_cap: 50_000, may_delegate: false },
        },
      })
      const session = await backend.start(run)
      const events: RunEvent[] = []
      for await (const event of backend.events(session)) events.push(event)

      expect(events[0]?.type).toBe('started')
      expect(events.at(-1)?.type).toBe('completed')
      const usage = events.filter((event) => event.type === 'usage')
      expect(usage.reduce((sum, event) => sum + (event.type === 'usage' ? event.tokens : 0), 0)).toBeGreaterThan(0)
    } finally {
      tools.close()
      await rm(workspace, { recursive: true, force: true })
    }
  })
})
