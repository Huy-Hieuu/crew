// Shared setup for the server's API tests: the real store, services and listeners, a fake Sandbox Provider,
// and a fake agent that reports over HTTP with the run files the Supervisor wrote.
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach } from 'vitest'
import type {
  NewTask,
  RunEventReport,
  RunSpec,
  SandboxProvider,
  SandboxRef,
  SandboxSpec,
  SandboxStatus,
  VolumeRef,
} from '@crew/contracts'
import { BOT_ID } from './bootstrap.ts'
import { loadConfig } from './config.ts'
import { silentLogger } from './log.ts'
import { startCrewServer } from './wire.ts'
import type { CrewServer } from './wire.ts'

export interface StartedSandbox {
  ref: SandboxRef
  spec: SandboxSpec
  runSpec: RunSpec
  runToken: string
  modelToken: string
}

/** Records starts and stops; a sandbox does nothing unless the test acts as its agent. */
export class FakeProvider implements SandboxProvider {
  started: StartedSandbox[] = []
  stopped: string[] = []
  onStart: ((sandbox: StartedSandbox) => void) | null = null
  #n = 0

  async ensureVolume(botId: string): Promise<VolumeRef> {
    return { crew_id: 'crew_local', bot_id: botId, name: `vol-${botId}` }
  }

  async start(spec: SandboxSpec): Promise<SandboxRef> {
    const read = (name: string) => readFileSync(join(spec.run_files_dir, name), 'utf8')
    const sandbox: StartedSandbox = {
      ref: { id: `sbx_${++this.#n}`, crew_id: spec.crew_id, bot_id: spec.bot_id, run_id: spec.run_id },
      spec,
      runSpec: JSON.parse(read('run-spec.json')) as RunSpec,
      runToken: read('run-token').trim(),
      modelToken: read('model-token').trim(),
    }
    this.started.push(sandbox)
    this.onStart?.(sandbox)
    return sandbox.ref
  }

  async status(ref: SandboxRef): Promise<SandboxStatus> {
    if (!this.started.some((s) => s.ref.id === ref.id)) return 'missing'
    return this.stopped.includes(ref.id) ? 'exited' : 'running'
  }

  async stop(ref: SandboxRef): Promise<void> {
    if (!this.stopped.includes(ref.id)) this.stopped.push(ref.id)
  }

  async list(crewId: string): Promise<SandboxRef[]> {
    return this.started.filter((s) => s.ref.crew_id === crewId).map((s) => s.ref)
  }
}

export interface TestServer {
  server: CrewServer
  provider: FakeProvider
  home: string
  /** fetch against the owner listener. */
  api(path: string, init?: RequestInit): Promise<Response>
  /** POST /crews/crew_local/tasks with a fresh or given Idempotency-Key. */
  createTask(body?: unknown, key?: string): Promise<Response>
  /** POST /runs/{run}/events on the sandbox listener. */
  report(runId: string, report: unknown, token?: string): Promise<Response>
}

export function newTask(overrides: Partial<NewTask> = {}): NewTask {
  return {
    assignee_bot_id: BOT_ID,
    title: 'Compare vendors',
    intent: 'Pick a vendor.',
    spec: 'Read the page and write comparison.md.',
    inputs: [],
    done_when: [{ check: 'artifact_exists', name: 'comparison.md' }],
    authority: { tools: ['web.fetch', 'artifact.write'], token_cap: 100_000, may_delegate: false },
    ...overrides,
  }
}

export function started(sandbox: StartedSandbox): RunEventReport['events'][number]['event'] {
  return {
    type: 'started',
    session_ref: {
      backend: 'claude-code',
      bot_id: sandbox.spec.bot_id,
      volume_ref: sandbox.spec.volume.name,
      session_id: randomUUID(),
      session_path: 'projects/session.jsonl',
    },
  }
}

export function completed(artifactIds: string[] = []): RunEventReport['events'][number]['event'] {
  return { type: 'completed', result: { summary: 'Done.', artifact_ids: artifactIds } }
}

/** One test server per call, stopped and removed after the test. */
export function testServers(): (opts?: { keepAliveMs?: number; anthropicUpstream?: string }) => Promise<TestServer> {
  const open: TestServer[] = []
  afterEach(async () => {
    for (const t of open.splice(0)) {
      await t.server.stop()
      rmSync(t.home, { recursive: true, force: true })
    }
  })
  return async (opts = {}) => {
    const home = mkdtempSync(join(tmpdir(), 'crew-server-'))
    const config = loadConfig({
      CREW_HOME: home,
      CREW_API_PORT: '0',
      CREW_SANDBOX_PORT: '0',
      CREW_MODEL_PORT: '0',
      CREW_ANTHROPIC_UPSTREAM: opts.anthropicUpstream,
      CREW_BACKEND_ENV: '{"ANTHROPIC_API_KEY":"placeholder"}',
    })
    const provider = new FakeProvider()
    const server = await startCrewServer({
      config,
      sandboxBind: '127.0.0.1',
      sandboxes: provider,
      keepAliveMs: opts.keepAliveMs,
      runnerPollMs: 50,
      logger: silentLogger,
    })
    const t: TestServer = {
      server,
      provider,
      home,
      api: (path, init) => fetch(`${server.urls.api}${path}`, init),
      createTask: (body = newTask(), key = randomUUID()) =>
        fetch(`${server.urls.api}/crews/crew_local/tasks`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'idempotency-key': key },
          body: JSON.stringify(body),
        }),
      report: (runId, report, token) =>
        fetch(`${server.urls.sandbox}/runs/${runId}/events`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
          },
          body: JSON.stringify(report),
        }),
    }
    open.push(t)
    return t
  }
}

export function sleep(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  setTimeout(resolve, ms)
  return promise
}

export async function until(cond: () => boolean | Promise<boolean>, timeoutMs = 10_000): Promise<void> {
  const end = Date.now() + timeoutMs
  while (!(await cond())) {
    if (Date.now() > end) throw new Error('until: timed out')
    await sleep(10)
  }
}

export interface SseMessage {
  id: number | null
  data: string | null
  comment: string | null
}

/** A small server-sent events client over fetch, collecting every message and comment. */
export function openStream(url: string, headers: Record<string, string> = {}) {
  const controller = new AbortController()
  const messages: SseMessage[] = []
  const response = fetch(url, { headers: { accept: 'text/event-stream', ...headers }, signal: controller.signal })
  const done = (async () => {
    const res = await response
    const decoder = new TextDecoder()
    let buffer = ''
    try {
      for await (const chunk of res.body as AsyncIterable<Uint8Array>) {
        buffer += decoder.decode(chunk, { stream: true })
        let end: number
        while ((end = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, end)
          buffer = buffer.slice(end + 2)
          const message: SseMessage = { id: null, data: null, comment: null }
          for (const line of block.split('\n')) {
            if (line.startsWith(':')) message.comment = line.slice(1).trim()
            else if (line.startsWith('id: ')) message.id = Number(line.slice(4))
            else if (line.startsWith('data: ')) message.data = line.slice(6)
          }
          messages.push(message)
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) throw error
    }
  })()
  return {
    response,
    messages,
    ids: () => messages.filter((m) => m.id !== null).map((m) => m.id!),
    close: async () => {
      controller.abort()
      await done.catch(() => {})
    },
  }
}
