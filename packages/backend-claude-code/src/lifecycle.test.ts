import { chmodSync, existsSync, readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ExecutionBackend, RunEvent, SessionRef } from '@crew/contracts'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { runSpec } from '../test/run-spec.ts'
import { createClaudeCodeBackend } from './backend.ts'
import type { ClaudeCodeOptions } from './args.ts'

const fakeClaude = join(import.meta.dirname, '..', 'test', 'fake-claude.ts')
const sandboxToken = 'sandbox.run.token-lifecycle'
const modelToken = 'model.run.token-lifecycle'

let root: string

beforeAll(async () => {
  chmodSync(fakeClaude, 0o755)
  root = await mkdtemp(join(tmpdir(), 'crew-backend-claude-code-'))
})

afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true })
})

interface Fake {
  backend: ExecutionBackend
  report: string
}

let fakes = 0
function fake(env: Record<string, string>, extra: Partial<ClaudeCodeOptions> = {}): Fake {
  const report = join(root, `report-${++fakes}.json`)
  const backend = createClaudeCodeBackend({
    bin: fakeClaude,
    configDir: join(root, 'login'),
    modelGatewayUrl: 'http://model-gateway:4402',
    toolGatewayUrl: 'http://sandbox-gateway:4401',
    runToken: sandboxToken,
    modelToken,
    extraEnv: { FAKE_CLAUDE_REPORT: report, ...env },
    ...extra,
  })
  return { backend, report }
}

interface Report {
  argv: string[]
  env: Record<string, string>
  cwd: string
  problems: string[]
  pid: number
}

function readReport(file: string): Report {
  return JSON.parse(readFileSync(file, 'utf8')) as Report
}

/** Reads the events in the background and resolves `seen(type)` once that event type arrives. */
function collect(backend: ExecutionBackend, session: SessionRef) {
  const events: RunEvent[] = []
  const waiters: { type: RunEvent['type']; resolve: () => void }[] = []
  const done = (async () => {
    for await (const event of backend.events(session)) {
      events.push(event)
      for (const waiter of waiters.filter((w) => w.type === event.type)) waiter.resolve()
    }
    return events
  })()
  function seen(type: RunEvent['type']) {
    const { promise, resolve } = Promise.withResolvers<void>()
    if (events.some((event) => event.type === type)) resolve()
    else waiters.push({ type, resolve })
    return promise
  }
  return { done, seen }
}

function alive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

describe('the backend against the fake CLI', { timeout: 60_000 }, () => {
  test('start runs the CLI with the trial flags in the workspace and streams a completed run', async () => {
    const workspace = await mkdtemp(join(root, 'workspace-'))
    const { backend, report } = fake({ FAKE_CLAUDE_FIXTURE: 'success', FAKE_CLAUDE_DELAY_MS: '5' })
    const session = await backend.start(runSpec({ workspace_path: workspace }))
    const events = await collect(backend, session).done

    expect(session).toMatchObject({ backend: 'claude-code', bot_id: 'bot_1', volume_ref: 'vol_1' })
    expect(events[0]).toEqual({ type: 'started', session_ref: session })
    expect(events.at(-1)).toEqual({
      type: 'completed',
      result: { summary: 'Saved the comparison as comparison.md.', artifact_ids: [] },
    })
    const seen = readReport(report)
    expect(seen.problems).toEqual([])
    expect(seen.cwd.endsWith(workspace.split('/').at(-1)!)).toBe(true)
    expect(seen.argv.slice(-2)).toEqual(['--session-id', session.session_id])
    expect(seen.env.ANTHROPIC_BASE_URL).toBe('http://model-gateway:4402/anthropic')
    expect(seen.env.ANTHROPIC_CUSTOM_HEADERS).toBe(`x-crew-run-token: ${modelToken}`)
    expect(seen.argv[1]).toContain('Compare vendor A and vendor B on price.')
    expect(seen.argv[1]).not.toContain(sandboxToken)
  })

  test('resume runs the CLI with --resume for the same session id', async () => {
    const workspace = await mkdtemp(join(root, 'workspace-'))
    const { backend, report } = fake({ FAKE_CLAUDE_FIXTURE: 'success', FAKE_CLAUDE_DELAY_MS: '5' })
    const run = runSpec({ workspace_path: workspace })
    const first = await backend.start(run)
    await collect(backend, first).done
    const resumed = await backend.resume(first, run)
    const events = await collect(backend, resumed).done

    expect(resumed).toEqual(first)
    expect(readReport(report).argv.slice(-2)).toEqual(['--resume', first.session_id])
    expect(events.at(-1)?.type).toBe('completed')
  })

  test('send is refused in Phase 1', async () => {
    const { backend } = fake({})
    const session = { backend: 'claude-code', bot_id: 'b', volume_ref: 'v', session_id: 's', session_path: 'p' }
    expect(await backend.send(session, { id: 'm1', text: 'hello', source_event_seq: 1 })).toBe('refused')
  })

  test('interrupt sends SIGINT and the run ends interrupted', async () => {
    const workspace = await mkdtemp(join(root, 'workspace-'))
    const { backend, report } = fake({ FAKE_CLAUDE_FIXTURE: 'killed-mid-turn', FAKE_CLAUDE_DELAY_MS: '5' })
    const session = await backend.start(runSpec({ workspace_path: workspace }))
    const run = collect(backend, session)
    await run.seen('tool_call')
    await backend.interrupt(session)
    const events = await run.done

    expect(events.at(-1)).toEqual({ type: 'failed', error_class: 'interrupted', retry_at: null })
    expect(events.filter((event) => event.type === 'failed')).toHaveLength(1)
    expect(alive(readReport(report).pid)).toBe(false)
  })

  test('stop ends a process that honours SIGTERM without waiting for the grace period', async () => {
    const workspace = await mkdtemp(join(root, 'workspace-'))
    const grace = 30_000
    const { backend, report } = fake(
      { FAKE_CLAUDE_FIXTURE: 'killed-mid-turn', FAKE_CLAUDE_DELAY_MS: '5' },
      { stopGraceMs: grace },
    )
    const session = await backend.start(runSpec({ workspace_path: workspace }))
    const run = collect(backend, session)
    await run.seen('tool_call')
    const before = performance.now()
    await backend.stop(session)
    const elapsed = performance.now() - before
    const events = await run.done

    expect(elapsed).toBeLessThan(grace)
    expect(events.at(-1)).toEqual({ type: 'failed', error_class: 'interrupted', retry_at: null })
    expect(alive(readReport(report).pid)).toBe(false)
  })

  test('stop kills a process that ignores SIGTERM after the grace period', async () => {
    const workspace = await mkdtemp(join(root, 'workspace-'))
    const grace = 1_000
    const { backend, report } = fake(
      { FAKE_CLAUDE_FIXTURE: 'killed-mid-turn', FAKE_CLAUDE_DELAY_MS: '5', FAKE_CLAUDE_IGNORE_SIGTERM: '1' },
      { stopGraceMs: grace },
    )
    const session = await backend.start(runSpec({ workspace_path: workspace }))
    const run = collect(backend, session)
    await run.seen('tool_call')
    const before = performance.now()
    await backend.stop(session)
    const elapsed = performance.now() - before
    const events = await run.done

    // Allow timer granularity below the grace period; the process survived SIGTERM until SIGKILL.
    expect(elapsed).toBeGreaterThanOrEqual(grace - 50)
    expect(alive(readReport(report).pid)).toBe(false)
    expect(events.at(-1)).toEqual({ type: 'failed', error_class: 'interrupted', retry_at: null })
  })

  test('a CLI that cannot start rejects start', async () => {
    const backend = createClaudeCodeBackend({
      bin: join(root, 'no-such-claude'),
      configDir: join(root, 'login'),
      modelGatewayUrl: 'http://model-gateway:4402',
      toolGatewayUrl: 'http://sandbox-gateway:4401',
      runToken: sandboxToken,
    })
    expect(existsSync(join(root, 'no-such-claude'))).toBe(false)
    await expect(backend.start(runSpec({ workspace_path: root }))).rejects.toThrow('could not be started')
  })
})
