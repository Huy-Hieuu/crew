// The Tool Gateway, first form: an MCP server over streamable HTTP that checks the sandbox run token,
// decides allow or deny, records every call before it is forwarded and again when it returns, and wraps
// every result in the labelled-data envelope. P1-12 mounts the handler on the sandbox listener.
import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { verifyRunToken } from '@crew/run-token'
import { z } from 'zod'
import { decide } from './decide.ts'
import { envelope } from './envelope.ts'
import { ARTIFACT_WRITE, artifactWrite, artifactWriteInput, type ArtifactSink } from './tools/artifact-write.ts'
import { ToolError, type ToolOutput } from './tools/tool.ts'
import { WEB_FETCH, webFetch, webFetchInput } from './tools/web-fetch.ts'

export interface ToolCallRecorder {
  called(
    runId: string,
    rec: {
      call_id: string
      tool: string
      args: unknown
      decision: 'allow' | 'deny'
      received_at: number
      forwarded_at: number | null
    },
  ): void
  returned(
    runId: string,
    rec: { call_id: string; ok: boolean; error: string | null; returned_at: number; result_bytes: number },
  ): void
}

export interface ToolGatewayOptions {
  tokenSecret: Uint8Array
  recorder: ToolCallRecorder
  artifacts: ArtifactSink
  /** allowPrivateHosts is for tests only. */
  fetch: { timeoutMs: number; maxBytes: number; allowPrivateHosts: string[] }
  /** Clock in epoch milliseconds; defaults to a high-resolution wall clock. */
  now?: () => number
}

interface GatewayTool {
  id: string
  mcpName: string
  description: string
  inputSchema: Record<string, unknown>
  /** Validates the raw arguments, then runs the tool. */
  run(args: unknown, runId: string, signal: AbortSignal): Promise<ToolOutput>
}

function defineTool<S extends z.ZodType>(tool: {
  id: string
  mcpName: string
  description: string
  input: S
  run: (args: z.infer<S>, runId: string, signal: AbortSignal) => Promise<ToolOutput> | ToolOutput
}): GatewayTool {
  const { input, run, ...rest } = tool
  const inputSchema: Record<string, unknown> = z.toJSONSchema(input)
  delete inputSchema.$schema
  return {
    ...rest,
    inputSchema,
    async run(args, runId, signal) {
      const parsed = input.safeParse(args)
      if (!parsed.success) throw new ToolError('invalid_arguments', z.prettifyError(parsed.error))
      return run(parsed.data, runId, signal)
    },
  }
}

function textResult(text: string, structured: Record<string, unknown>, isError: boolean): CallToolResult {
  return { content: [{ type: 'text', text }], structuredContent: structured, isError }
}

function errorResult(error: ToolError): CallToolResult {
  const text = envelope('Crew Tool Gateway', `error: ${error.type}`, error.message)
  return textResult(text, { error: { type: error.type, message: error.message } }, true)
}

export function createToolGateway(opts: ToolGatewayOptions): {
  handler: (req: IncomingMessage, res: ServerResponse) => void
} {
  const { recorder, artifacts } = opts
  const now = opts.now ?? (() => performance.timeOrigin + performance.now())
  const tools = [
    defineTool({
      ...WEB_FETCH,
      description: 'Fetch an http or https web page with GET and return its text.',
      input: webFetchInput,
      run: (args, _runId, signal) => webFetch(args.url, opts.fetch, signal),
    }),
    defineTool({
      ...ARTIFACT_WRITE,
      description: "Store a text artifact, such as the final report, for this run's task.",
      input: artifactWriteInput,
      run: (args, runId) => artifactWrite(artifacts, runId, args),
    }),
  ]
  const byMcpName = new Map(tools.map((tool) => [tool.mcpName, tool]))
  const listing = {
    tools: tools.map((tool) => ({ name: tool.mcpName, description: tool.description, inputSchema: tool.inputSchema })),
  }

  async function callTool(
    runId: string,
    receivedAt: number,
    params: { name: string; arguments?: Record<string, unknown> },
    signal: AbortSignal,
  ): Promise<CallToolResult> {
    const tool = byMcpName.get(params.name)
    const decision = decide(tool?.id ?? null)
    const callId = randomUUID()
    const args = params.arguments ?? {}
    const forwardedAt = decision === 'allow' ? now() : null
    recorder.called(runId, {
      call_id: callId,
      tool: tool?.id ?? params.name,
      args,
      decision,
      received_at: receivedAt,
      forwarded_at: forwardedAt,
    })

    let result: CallToolResult
    let error: ToolError | null = null
    if (!tool || decision === 'deny') {
      error = new ToolError('denied', `The tool ${params.name} is not available to this run`)
      result = errorResult(error)
    } else {
      try {
        const output = await tool.run(args, runId, signal)
        result = textResult(envelope(output.source, output.what, output.content), output.structured, false)
      } catch (caught) {
        error = caught instanceof ToolError ? caught : new ToolError('internal', 'The tool failed')
        result = errorResult(error)
      }
    }
    const text = result.content.map((part) => (part.type === 'text' ? part.text : '')).join('')
    recorder.returned(runId, {
      call_id: callId,
      ok: error === null,
      error: error?.type ?? null,
      returned_at: now(),
      result_bytes: Buffer.byteLength(text),
    })
    return result
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const receivedAt = now()
    const token = req.headers.authorization?.match(/^Bearer\s+(\S+)\s*$/i)?.[1]
    const verified = token ? verifyRunToken(opts.tokenSecret, token, { aud: 'sandbox', now: Date.now() }) : null
    if (!verified?.ok) {
      res.writeHead(401, { 'content-type': 'application/json', 'www-authenticate': 'Bearer' })
      res.end(JSON.stringify({ error: 'unauthorized', reason: verified?.reason ?? 'missing_token' }))
      return
    }
    // Stateless streamable HTTP: one POST carries one exchange, so there is no stream to GET or session to DELETE.
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'POST' }).end()
      return
    }
    const runId = verified.claims.run_id
    const mcp = new McpServer({ name: 'crew', version: '1.0.0' }, { capabilities: { tools: {} } })
    mcp.server.setRequestHandler(ListToolsRequestSchema, () => listing)
    mcp.server.setRequestHandler(CallToolRequestSchema, (request, extra) =>
      callTool(runId, receivedAt, request.params, extra.signal),
    )
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    res.once('close', () => void mcp.close())
    await mcp.connect(transport)
    await transport.handleRequest(req, res)
  }

  return {
    handler(req, res) {
      handle(req, res).catch(() => {
        if (!res.headersSent) res.writeHead(500).end()
        else res.destroy()
      })
    },
  }
}
