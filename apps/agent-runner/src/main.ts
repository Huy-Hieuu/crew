// The Agent Runner entry point inside the sandbox: reads the run files the Supervisor wrote through the Sandbox Provider,
// finds the backend, runs one session and exits with 0, 1, 2 or 3 (see run.ts).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { RunSpec } from '@crew/contracts'
import { loadBackend } from './discover.ts'
import { httpTransport, Reporter } from './reporter.ts'
import { abortOnTermination, runAgent } from './run.ts'

/** The read-only run files directory: run-spec.json, run-token and model-token, plus the optional settings below. */
const RUN_DIR = '/run/crew'

/**
 * Optional /run/crew/runner-settings.json: non-secret reporting settings, for tests and operators.
 * Every field is optional and falls back to the reporter's default.
 */
interface RunnerSettings {
  heartbeat_ms?: number
  give_up_ms?: number
  buffer_limit?: number
  stop_grace_ms?: number
}

function log(line: string): void {
  // Fixed messages only: never a token, a brief or raw backend output.
  process.stderr.write(`crew agent-runner: ${line}\n`)
}

/** Reads an optional JSON file of the run files directory; a missing file is an empty object. */
function readOptional(name: string): unknown {
  let text: string
  try {
    text = readFileSync(join(RUN_DIR, name), 'utf8')
  } catch {
    return {}
  }
  return JSON.parse(text)
}

function settingsFrom(value: unknown): RunnerSettings {
  const settings: RunnerSettings = {}
  if (typeof value !== 'object' || value === null) throw new Error('runner-settings.json is not an object')
  for (const key of ['heartbeat_ms', 'give_up_ms', 'buffer_limit', 'stop_grace_ms'] as const) {
    const field = (value as Record<string, unknown>)[key]
    if (field === undefined) continue
    if (typeof field !== 'number' || !Number.isInteger(field) || field <= 0) {
      throw new Error(`runner-settings.json field ${key} is not a positive integer`)
    }
    settings[key] = field
  }
  return settings
}

/**
 * Optional /run/crew/backend-env.json: non-secret environment for the backend, written by the Supervisor in test mode
 * only, for example the stand-in model's placeholder ANTHROPIC_API_KEY. With a real login it is absent.
 */
function backendEnvFrom(value: unknown): Record<string, string> | undefined {
  if (typeof value !== 'object' || value === null) throw new Error('backend-env.json is not an object')
  const entries = Object.entries(value)
  if (entries.length === 0) return undefined
  for (const [, field] of entries) {
    if (typeof field !== 'string') throw new Error('backend-env.json values must be strings')
  }
  return Object.fromEntries(entries) as Record<string, string>
}

async function main(): Promise<number> {
  let spec: RunSpec
  let runToken: string
  let modelToken: string
  let settings: RunnerSettings
  let extraEnv: Record<string, string> | undefined
  try {
    spec = JSON.parse(readFileSync(join(RUN_DIR, 'run-spec.json'), 'utf8')) as RunSpec
    runToken = readFileSync(join(RUN_DIR, 'run-token'), 'utf8').trim()
    modelToken = readFileSync(join(RUN_DIR, 'model-token'), 'utf8').trim()
    settings = settingsFrom(readOptional('runner-settings.json'))
    extraEnv = backendEnvFrom(readOptional('backend-env.json'))
  } catch (error) {
    // Without the run files nothing can be reported; the Supervisor sees the exit and the missing heartbeat.
    log(`cannot read the run files: ${error instanceof SyntaxError ? 'invalid JSON' : (error as Error).message}`)
    return 2
  }

  const reporter = new Reporter({
    transport: httpTransport(spec.tool_gateway_url, spec.run_id, runToken),
    incarnation: spec.incarnation,
    heartbeatMs: settings.heartbeat_ms,
    giveUpMs: settings.give_up_ms,
    bufferLimit: settings.buffer_limit,
  })
  const code = await runAgent({
    spec,
    reporter,
    signal: abortOnTermination(),
    graceMs: settings.stop_grace_ms,
    backend: () =>
      loadBackend(spec.backend, {
        configDir: process.env.CLAUDE_CONFIG_DIR ?? '/login',
        modelGatewayUrl: spec.model_gateway_url,
        toolGatewayUrl: spec.tool_gateway_url,
        runToken,
        modelToken,
        extraEnv,
      }),
  })
  log(`run ${spec.run_id} exits with ${code}${reporter.failure ? ` (report ${reporter.failure})` : ''}`)
  return code
}

process.exit(await main())
