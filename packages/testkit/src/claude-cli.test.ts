import http from 'node:http'
import { spawn, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { z } from 'zod'
import { startFixtureSite, type FixtureSite } from './fixture-site.ts'
import { closeServer, listen } from './http.ts'
import { artifactContent, artifactMediaType, artifactName, finalText } from './scripts.ts'
import { startStandInModel, type StandInModel } from './stand-in-model.ts'

const claudeVersion = spawnSync('claude', ['--version'], { encoding: 'utf8' })
const hasClaude = claudeVersion.status === 0
const inCi = process.env.CI === 'true'
if (!hasClaude && !inCi) console.log('SKIP claude-cli.test.ts: the claude CLI is not on PATH')

/** A placeholder, never a real key; the stand-in model accepts any value and never records it. */
const placeholderApiKey = 'crew-stand-in-placeholder-key'
const toolNames = ['mcp__crew__web_fetch', 'mcp__crew__artifact_write']

interface Artifact {
  name: string
  media_type: string
  content: string
}

interface ToolServer {
  url: string
  fetched: string[]
  artifacts: Artifact[]
  close(): Promise<void>
}

/** A small stand-in for the Tool Gateway's MCP server, offering web_fetch and artifact_write over streamable HTTP. */
async function startToolServer(allowedOrigin: string): Promise<ToolServer> {
  const fetched: string[] = []
  const artifacts: Artifact[] = []
  const text = (value: string) => ({ content: [{ type: 'text' as const, text: value }] })
  const server = http.createServer(async (req, res) => {
    if (req.url !== '/mcp' || req.method !== 'POST') {
      res.writeHead(405).end()
      return
    }
    const mcp = new McpServer({ name: 'crew', version: '0.0.0' })
    mcp.registerTool(
      'web_fetch',
      { description: 'Fetch a web page and return its text', inputSchema: { url: z.string() } },
      async ({ url }) => {
        fetched.push(url)
        if (new URL(url).origin !== allowedOrigin) return { ...text('Refused: not the fixture site'), isError: true }
        const response = await fetch(url)
        return text(await response.text())
      },
    )
    mcp.registerTool(
      'artifact_write',
      {
        description: 'Save an artifact of the task',
        inputSchema: { name: z.string(), media_type: z.string(), content: z.string() },
      },
      async (artifact) => {
        artifacts.push(artifact)
        return text(`Saved ${artifact.name}`)
      },
    )
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    res.once('close', () => void mcp.close())
    await mcp.connect(transport)
    await transport.handleRequest(req, res)
  })
  const port = await listen(server, 0)
  return { url: `http://127.0.0.1:${port}/mcp`, fetched, artifacts, close: () => closeServer(server) }
}

interface CliRun {
  code: number | null
  events: Record<string, unknown>[]
  stderr: string
}

function runClaude(args: string[], env: NodeJS.ProcessEnv, cwd: string): Promise<CliRun> {
  const { promise, resolve, reject } = Promise.withResolvers<CliRun>()
  const child = spawn('claude', args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk))
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk))
  const timer = setTimeout(() => child.kill('SIGKILL'), 100_000)
  child.once('error', reject)
  child.once('close', (code) => {
    clearTimeout(timer)
    const events = stdout
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line) as Record<string, unknown>)
    resolve({ code, events, stderr })
  })
  return promise
}

/** Sums the CLI's per-model usage, which covers the main model and every side model it called. */
function cliUsage(result: Record<string, unknown>) {
  const models = Object.values(result.modelUsage as Record<string, Record<string, number>>)
  const sum = (field: string) => models.reduce((total, model) => total + (model[field] ?? 0), 0)
  return {
    input: sum('inputTokens'),
    output: sum('outputTokens'),
    cacheRead: sum('cacheReadInputTokens'),
    cacheWrite: sum('cacheCreationInputTokens'),
  }
}

describe.skipIf(!hasClaude && !inCi)('claude CLI against the stand-in model', () => {
  let site: FixtureSite
  let model: StandInModel
  let tools: ToolServer
  let root: string

  beforeAll(async () => {
    site = await startFixtureSite()
    model = await startStandInModel({ script: 'research-one-page' })
    tools = await startToolServer(site.url)
    root = await mkdtemp(join(tmpdir(), 'crew-testkit-claude-'))
  })

  afterAll(async () => {
    await Promise.all([site?.close(), model?.close(), tools?.close()])
    if (root) await rm(root, { recursive: true, force: true })
  })

  test('completes the research-one-page script and reports the stand-in usage', { timeout: 120_000 }, async () => {
    expect(hasClaude, 'the claude CLI must be installed in CI').toBe(true)
    const home = join(root, 'home')
    const configDir = join(root, 'claude-config')
    const workspace = join(root, 'workspace')
    await Promise.all([home, configDir, workspace].map((dir) => mkdir(dir, { recursive: true })))

    // Built from nothing, so no login, token or key of the machine reaches the CLI.
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      HOME: home,
      TMPDIR: tmpdir(),
      CLAUDE_CONFIG_DIR: configDir,
      ANTHROPIC_BASE_URL: model.url,
      ANTHROPIC_API_KEY: placeholderApiKey,
      DISABLE_AUTOUPDATER: '1',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY: '1',
      ENABLE_TOOL_SEARCH: 'false',
      MCP_TIMEOUT: '10000',
    }
    const mcpConfig = JSON.stringify({ mcpServers: { crew: { type: 'http', url: tools.url } } })
    const settings = JSON.stringify({ disableAllHooks: true })
    const prompt = `Compare the vendors. Read ${site.url}/vendor-a and save a comparison as ${artifactName}.`
    const run = await runClaude(
      [
        '-p',
        prompt,
        '--output-format',
        'stream-json',
        '--verbose',
        '--tools',
        '',
        '--strict-mcp-config',
        '--mcp-config',
        mcpConfig,
        '--setting-sources',
        '',
        '--settings',
        settings,
        '--max-turns',
        '6',
        '--allowedTools',
        ...toolNames,
      ],
      env,
      workspace,
    )

    expect(run.code, `claude exited with ${run.code}: ${run.stderr.slice(-2000)}`).toBe(0)
    expect(model.problems()).toEqual([])
    const result = run.events.findLast((event) => event.type === 'result')
    expect(result).toMatchObject({ subtype: 'success', is_error: false, result: finalText })
    expect(tools.fetched).toEqual([`${site.url}/vendor-a`])
    expect(tools.artifacts).toEqual([{ name: artifactName, media_type: artifactMediaType, content: artifactContent }])

    // Built-in tools are off: every model request offers the crew tools only, and the main model sees both.
    const requests = model.requests()
    const messages = requests.filter((request) => request.path === '/v1/messages')
    for (const request of messages) expect(toolNames).toEqual(expect.arrayContaining(request.offeredTools))
    const main = messages.filter((request) => !/haiku/i.test(request.model ?? ''))
    expect(main).toHaveLength(3)
    for (const request of main) expect(request.offeredTools.toSorted()).toEqual(toolNames.toSorted())
    expect(requests.every((request) => request.hasAuthorization)).toBe(true)

    // The CLI's final usage, summed over result.modelUsage, equals what the stand-in answered.
    expect(cliUsage(result!)).toEqual(model.usageTotals())
  })
})
