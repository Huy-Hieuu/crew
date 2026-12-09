import { describe, expect, test } from 'vitest'
import { runSpec } from '../test/run-spec.ts'
import { buildArgs, buildEnv, mcpConfig, type ClaudeCodeOptions } from './args.ts'

const sandboxToken = 'sandbox.run.token-0123456789'
const modelToken = 'model.run.token-9876543210'
const sessionId = '0b7c4f6e-8a2d-4c1e-9f3a-5d6b7c8e9f01'

const opts: ClaudeCodeOptions = {
  configDir: '/login',
  modelGatewayUrl: 'http://model-gateway:4402',
  toolGatewayUrl: 'http://sandbox-gateway:4401',
  runToken: sandboxToken,
  modelToken,
}
const parentEnv = {
  PATH: '/usr/local/bin:/usr/bin:/bin',
  HOME: '/home/crew',
  TMPDIR: '/tmp',
  ANTHROPIC_API_KEY: 'parent-key-must-not-leak',
  CLAUDE_CODE_OAUTH_TOKEN: 'parent-oauth-must-not-leak',
  CREW_SECRET: 'nope',
}
const expectedMcpConfig = JSON.stringify({
  mcpServers: {
    crew: {
      type: 'http',
      url: 'http://sandbox-gateway:4401/mcp',
      headers: { Authorization: `Bearer ${sandboxToken}` },
    },
  },
})

function trialFlags(prompt: string, sessionFlag: '--session-id' | '--resume') {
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
    expectedMcpConfig,
    '--settings',
    '{"disableAllHooks":true}',
    '--setting-sources',
    '',
    '--model',
    'claude-sonnet-4-6',
    '--max-turns',
    '12',
    '--allowedTools',
    'mcp__crew__web_fetch',
    'mcp__crew__artifact_write',
    sessionFlag,
    sessionId,
  ]
}

describe('command line', () => {
  test('start uses the trial flags with a fresh session id', () => {
    expect(buildArgs(opts, runSpec(), 'the brief', { sessionId, resume: false })).toEqual(
      trialFlags('the brief', '--session-id'),
    )
  })

  test('resume replaces --session-id with --resume and changes nothing else', () => {
    expect(buildArgs(opts, runSpec(), 'continue', { sessionId, resume: true })).toEqual(
      trialFlags('continue', '--resume'),
    )
  })

  test('the built-in tools flag and the strict MCP flag are always present', () => {
    for (const resume of [false, true]) {
      const args = buildArgs(opts, runSpec(), 'x', { sessionId, resume })
      expect(args[args.indexOf('--tools') + 1]).toBe('')
      expect(args).toContain('--strict-mcp-config')
      expect(args).not.toContain('--bare')
      expect(args.some((arg) => /dangerously|bypass/i.test(arg))).toBe(false)
    }
  })

  test('the MCP configuration names only the Tool Gateway, and a trailing slash in its URL is dropped', () => {
    expect(mcpConfig({ toolGatewayUrl: 'http://sandbox-gateway:4401/', runToken: sandboxToken })).toBe(
      expectedMcpConfig,
    )
  })
})

describe('environment', () => {
  test('is built from PATH, HOME and TMPDIR only, plus the trial settings', () => {
    expect(buildEnv(opts, parentEnv)).toEqual({
      PATH: '/usr/local/bin:/usr/bin:/bin',
      HOME: '/home/crew',
      TMPDIR: '/tmp',
      CLAUDE_CONFIG_DIR: '/login',
      DISABLE_AUTOUPDATER: '1',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY: '1',
      ENABLE_TOOL_SEARCH: 'false',
      MCP_TIMEOUT: '10000',
      MCP_TOOL_TIMEOUT: '120000',
      ANTHROPIC_BASE_URL: 'http://model-gateway:4402/anthropic',
      ANTHROPIC_CUSTOM_HEADERS: `x-crew-run-token: ${modelToken}`,
    })
  })

  test('the vendor default base URL and no model token leave both variables unset', () => {
    const env = buildEnv({ configDir: '/login', modelGatewayUrl: null }, parentEnv)
    expect(env).not.toHaveProperty('ANTHROPIC_BASE_URL')
    expect(env).not.toHaveProperty('ANTHROPIC_CUSTOM_HEADERS')
  })

  test('extraEnv adds non-secret test settings last', () => {
    const env = buildEnv({ ...opts, extraEnv: { ANTHROPIC_API_KEY: 'placeholder', MCP_TIMEOUT: '5000' } }, parentEnv)
    expect(env.ANTHROPIC_API_KEY).toBe('placeholder')
    expect(env.MCP_TIMEOUT).toBe('5000')
  })
})

describe('run tokens', () => {
  test('appear only where the trial note and the wiring contract put them', () => {
    const args = buildArgs(opts, runSpec(), 'the brief', { sessionId, resume: false })
    const env = buildEnv(opts, parentEnv)
    // The sandbox token is only the Tool Gateway bearer inside --mcp-config.
    const withSandbox = args.filter((arg) => arg.includes(sandboxToken))
    expect(withSandbox).toEqual([expectedMcpConfig])
    expect(Object.values(env).some((value) => value.includes(sandboxToken))).toBe(false)
    // The model token is only the Model Gateway header.
    expect(args.some((arg) => arg.includes(modelToken))).toBe(false)
    const withModel = Object.entries(env).filter(([, value]) => value.includes(modelToken))
    expect(withModel).toEqual([['ANTHROPIC_CUSTOM_HEADERS', `x-crew-run-token: ${modelToken}`]])
  })

  test('no credential of the parent environment reaches the CLI', () => {
    const env = buildEnv(opts, parentEnv)
    for (const name of ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_AUTH_TOKEN', 'CREW_SECRET']) {
      expect(env).not.toHaveProperty(name)
    }
  })
})
