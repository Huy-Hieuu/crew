// Shared setup for the Tool Gateway tests: a loopback listener around the handler, a recorder and an
// artifact sink that write into one ordered log, and an MCP client from the official SDK.
import http from 'node:http'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { issueRunToken } from '@crew/run-token'
import { createToolGateway, type ToolCallRecorder } from './gateway.ts'

async function listen(server: http.Server): Promise<number> {
  const { promise, resolve } = Promise.withResolvers<void>()
  server.listen(0, '127.0.0.1', resolve)
  await promise
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('The server has no TCP address')
  return address.port
}

function closeServer(server: http.Server): Promise<void> {
  const { promise, resolve, reject } = Promise.withResolvers<void>()
  server.close((error) => (error ? reject(error) : resolve()))
  server.closeAllConnections()
  return promise
}

export const tokenSecret = new Uint8Array(32).fill(7)

export function runToken(aud: 'sandbox' | 'model' = 'sandbox', runId = 'run-1', secret = tokenSecret): string {
  return issueRunToken(secret, {
    crew_id: 'crew-1',
    run_id: runId,
    incarnation: 'inc-1',
    aud,
    exp: Date.now() + 600_000,
  })
}

type CalledRecord = Parameters<ToolCallRecorder['called']>[1]
type ReturnedRecord = Parameters<ToolCallRecorder['returned']>[1]

export type LogEntry =
  | { kind: 'called'; runId: string; rec: CalledRecord }
  | { kind: 'returned'; runId: string; rec: ReturnedRecord }
  | { kind: 'artifact'; runId: string; input: { name: string; media_type: string; content: string } }
  | { kind: 'tool'; what: string }

export interface TestGateway {
  /** The MCP endpoint; the path is the test's choice, as the handler serves whatever URL it receives. */
  url: string
  log: LogEntry[]
  connect(token?: string): Promise<Client>
  close(): Promise<void>
}

export async function startGateway(
  fetch: Partial<{ timeoutMs: number; maxBytes: number; allowPrivateHosts: string[] }> = {},
): Promise<TestGateway> {
  const log: LogEntry[] = []
  let artifactCount = 0
  const gateway = createToolGateway({
    tokenSecret,
    recorder: {
      called: (runId, rec) => log.push({ kind: 'called', runId, rec }),
      returned: (runId, rec) => log.push({ kind: 'returned', runId, rec }),
    },
    artifacts: {
      write(runId, input) {
        log.push({ kind: 'artifact', runId, input })
        artifactCount += 1
        return { artifact_id: `art-${artifactCount}` }
      },
    },
    fetch: { timeoutMs: 5000, maxBytes: 1_000_000, allowPrivateHosts: ['127.0.0.1'], ...fetch },
  })
  const server = http.createServer(gateway.handler)
  const port = await listen(server)
  const clients: Client[] = []
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    log,
    async connect(token = runToken()) {
      const client = new Client({ name: 'crew-tool-gateway-test', version: '0.0.0' })
      const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      })
      await client.connect(transport)
      clients.push(client)
      return client
    },
    async close() {
      // Idempotent, so a test file's afterEach may close a gateway an earlier test already closed.
      if (!server.listening) return
      await Promise.all(clients.splice(0).map((client) => client.close()))
      await closeServer(server)
    },
  }
}

/** Starts a loopback HTTP server for one test, for pages the fixture site does not have. */
export async function startServer(
  handler: http.RequestListener,
): Promise<{ url: string; port: number; close(): Promise<void> }> {
  const server = http.createServer(handler)
  const port = await listen(server)
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    close: () => closeServer(server),
  }
}

/** The one text block of a tool result. */
export function resultText(result: CallToolResult): string {
  const [first] = result.content
  if (result.content.length !== 1 || first?.type !== 'text') throw new Error('Expected one text block')
  return first.text
}
