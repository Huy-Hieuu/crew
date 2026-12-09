// The command line and environment of the Claude Code CLI, copied from docs/trials/backend-claude-code.md.
import type { RunSpec } from '@crew/contracts'

/** The MCP server name of the Tool Gateway in the CLI's configuration, which prefixes every model-facing tool name. */
export const MCP_SERVER_NAME = 'crew'

/** The only tools the CLI may call: the Tool Gateway's tools, under the `crew` MCP server. */
export const ALLOWED_TOOLS = ['mcp__crew__web_fetch', 'mcp__crew__artifact_write'] as const

export interface ClaudeCodeOptions {
  /** The CLI executable; default `claude`. Tests point it at the fake. */
  bin?: string
  /** CLAUDE_CONFIG_DIR: the vendor login mount, `/login` in the sandbox, whose `projects` links to the bot volume. */
  configDir: string
  /**
   * The Model Gateway listener, for example `http://model-gateway:4402`; the CLI gets `<url>/anthropic` as its base URL.
   * `null` leaves the base URL at the vendor default, which only the live test does.
   */
  modelGatewayUrl: string | null
  /** The sandbox listener, for example `http://sandbox-gateway:4401`; the Tool Gateway's MCP endpoint is `<url>/mcp`. */
  toolGatewayUrl: string
  /** The run token with audience `sandbox`, sent to the Tool Gateway as `Authorization: Bearer`. */
  runToken: string
  /** The run token with audience `model`, sent to the Model Gateway in the `x-crew-run-token` header. */
  modelToken?: string
  /** Non-secret settings for tests, applied last, for example the stand-in path's placeholder ANTHROPIC_API_KEY. */
  extraEnv?: Record<string, string>
  /** How long `stop()` waits after SIGTERM before SIGKILL; default 10 seconds. */
  stopGraceMs?: number
  /** MCP_TIMEOUT, the MCP connection timeout; default 10 seconds as in the trial. */
  mcpTimeoutMs?: number
  /** MCP_TOOL_TIMEOUT, the bound on one tool call; default 120 seconds as in the trial. */
  mcpToolTimeoutMs?: number
}

/** Which session the CLI runs: a fresh one with a chosen id, or an existing one to resume. */
export interface SessionChoice {
  sessionId: string
  resume: boolean
}

/** The MCP configuration naming only the Tool Gateway, with the sandbox run token. */
export function mcpConfig(opts: Pick<ClaudeCodeOptions, 'toolGatewayUrl' | 'runToken'>): string {
  return JSON.stringify({
    mcpServers: {
      [MCP_SERVER_NAME]: {
        type: 'http',
        url: `${opts.toolGatewayUrl.replace(/\/+$/, '')}/mcp`,
        headers: { Authorization: `Bearer ${opts.runToken}` },
      },
    },
  })
}

/** The CLI arguments for one headless invocation: built-in tools off, strict MCP configuration, structured output. */
export function buildArgs(
  opts: Pick<ClaudeCodeOptions, 'toolGatewayUrl' | 'runToken'>,
  run: Pick<RunSpec, 'model' | 'max_turns'>,
  prompt: string,
  session: SessionChoice,
): string[] {
  return [
    '-p',
    prompt,
    '--output-format',
    'stream-json',
    '--verbose',
    '--tools',
    '',
    '--strict-mcp-config',
    '--mcp-config',
    mcpConfig(opts),
    '--settings',
    '{"disableAllHooks":true}',
    '--setting-sources',
    '',
    '--model',
    run.model,
    '--max-turns',
    String(run.max_turns),
    '--allowedTools',
    ...ALLOWED_TOOLS,
    session.resume ? '--resume' : '--session-id',
    session.sessionId,
  ]
}

/**
 * The CLI environment, built from nothing but PATH, HOME and TMPDIR of the parent, so no parent credential leaks in.
 * No API key or OAuth token is ever set here; the CLI uses its own login under CLAUDE_CONFIG_DIR.
 */
export function buildEnv(
  opts: Pick<
    ClaudeCodeOptions,
    'configDir' | 'modelGatewayUrl' | 'modelToken' | 'extraEnv' | 'mcpTimeoutMs' | 'mcpToolTimeoutMs'
  >,
  parentEnv: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const env: Record<string, string> = {}
  for (const name of ['PATH', 'HOME', 'TMPDIR'] as const) {
    const value = parentEnv[name]
    if (value !== undefined) env[name] = value
  }
  env.CLAUDE_CONFIG_DIR = opts.configDir
  env.DISABLE_AUTOUPDATER = '1'
  env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1'
  env.CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY = '1'
  env.ENABLE_TOOL_SEARCH = 'false'
  env.MCP_TIMEOUT = String(opts.mcpTimeoutMs ?? 10_000)
  env.MCP_TOOL_TIMEOUT = String(opts.mcpToolTimeoutMs ?? 120_000)
  if (opts.modelGatewayUrl !== null) env.ANTHROPIC_BASE_URL = `${opts.modelGatewayUrl.replace(/\/+$/, '')}/anthropic`
  if (opts.modelToken !== undefined) env.ANTHROPIC_CUSTOM_HEADERS = `x-crew-run-token: ${opts.modelToken}`
  return { ...env, ...opts.extraEnv }
}
