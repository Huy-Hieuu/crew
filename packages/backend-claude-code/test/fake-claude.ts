#!/usr/bin/env node
// A fake Claude Code CLI for the backend's tests. It checks it received the trial's flags and environment, then replays
// a fixture from test/fixtures chosen by FAKE_CLAUDE_FIXTURE, with a delay between lines.
//
// FAKE_CLAUDE_FIXTURE        fixture name, default `success`
// FAKE_CLAUDE_DELAY_MS       delay before each line, default 25
// FAKE_CLAUDE_REPORT         file to write { argv, env, cwd, problems, pid } to, for the test to read
// FAKE_CLAUDE_IGNORE_SIGTERM `1` to ignore SIGTERM, so only SIGKILL ends it
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const argv = process.argv.slice(2)
const env = process.env
const problems: string[] = []

const expected: (string | null)[] = [
  '-p',
  null,
  '--output-format',
  'stream-json',
  '--verbose',
  '--tools',
  '',
  '--strict-mcp-config',
  '--mcp-config',
  null,
  '--settings',
  '{"disableAllHooks":true}',
  '--setting-sources',
  '',
  '--model',
  null,
  '--max-turns',
  null,
  '--allowedTools',
  'mcp__crew__web_fetch',
  'mcp__crew__artifact_write',
  null,
  null,
]
if (argv.length !== expected.length) problems.push(`expected ${expected.length} arguments, got ${argv.length}`)
expected.forEach((value, index) => {
  if (value !== null && argv[index] !== value) problems.push(`argument ${index} is not ${JSON.stringify(value)}`)
})
if (!argv[1]) problems.push('the prompt is empty')
if (!argv[15]) problems.push('the model is empty')
if (!/^[1-9][0-9]*$/.test(argv[17] ?? '')) problems.push('--max-turns is not a positive integer')
if (argv[21] !== '--session-id' && argv[21] !== '--resume') problems.push('neither --session-id nor --resume')
const sessionId = argv[22] ?? ''
if (!/^[0-9a-f-]{36}$/.test(sessionId)) problems.push('the session id is not a UUID')

try {
  const config = JSON.parse(argv[9] ?? '') as { mcpServers?: Record<string, Record<string, unknown>> }
  const servers = Object.keys(config.mcpServers ?? {})
  const crew = config.mcpServers?.crew
  if (servers.length !== 1 || !crew) problems.push('the MCP configuration does not name only `crew`')
  else {
    if (crew.type !== 'http') problems.push('the crew MCP server is not http')
    if (typeof crew.url !== 'string' || !crew.url.endsWith('/mcp'))
      problems.push('the crew MCP url does not end in /mcp')
    const headers = crew.headers as Record<string, string> | undefined
    if (!headers?.Authorization?.startsWith('Bearer ')) problems.push('the crew MCP server has no bearer header')
  }
} catch {
  problems.push('--mcp-config is not JSON')
}

const requiredEnv: Record<string, string | null> = {
  CLAUDE_CONFIG_DIR: null,
  DISABLE_AUTOUPDATER: '1',
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY: '1',
  ENABLE_TOOL_SEARCH: 'false',
  MCP_TIMEOUT: null,
  MCP_TOOL_TIMEOUT: null,
}
for (const [name, value] of Object.entries(requiredEnv)) {
  if (!env[name] || (value !== null && env[name] !== value)) problems.push(`environment ${name} is wrong`)
}

if (env.FAKE_CLAUDE_REPORT) {
  writeFileSync(env.FAKE_CLAUDE_REPORT, JSON.stringify({ argv, env, cwd: process.cwd(), problems, pid: process.pid }))
}
if (problems.length > 0) {
  process.stderr.write(`fake-claude: ${problems.join('; ')}\n`)
  process.exit(2)
}

process.on('SIGINT', () => process.exit(130))
process.on('SIGTERM', () => {
  if (env.FAKE_CLAUDE_IGNORE_SIGTERM !== '1') process.exit(143)
})

const fixtures = join(import.meta.dirname, 'fixtures')
const fixture = env.FAKE_CLAUDE_FIXTURE ?? 'success'
const exits = JSON.parse(readFileSync(join(fixtures, 'index.json'), 'utf8')) as Record<
  string,
  { exit_code: number | null }
>
const exitCode = exits[fixture]?.exit_code
const lines = readFileSync(join(fixtures, `${fixture}.jsonl`), 'utf8')
  .split('\n')
  .filter(Boolean)
const delay = Number(env.FAKE_CLAUDE_DELAY_MS ?? 25)

for (const line of lines) {
  await sleep(delay)
  process.stdout.write(`${line.replaceAll('{{session_id}}', sessionId)}\n`)
}
if (exitCode === null || exitCode === undefined) {
  // Killed mid-turn: wait, as a CLI blocked on a model or tool call does, until a signal ends the process.
  setInterval(() => {}, 1000)
} else {
  process.exitCode = exitCode
}
