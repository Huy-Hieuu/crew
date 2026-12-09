// A real store, Task Service and Durable Runner around the Supervisor, with a fake Sandbox Provider and a fake agent.
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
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
import { createDurableRunner } from '@crew/durable-runner'
import type { DurableRunner } from '@crew/durable-runner'
import { openCrewStore } from '@crew/storage'
import type { CrewStore, Job } from '@crew/storage'
import { createTaskService } from '@crew/task-service'
import type { TaskService } from '@crew/task-service'
import { registerSupervisor } from './supervisor.ts'
import type { SupervisorConfig, SupervisorDeps } from './supervisor.ts'

export const CREW_ID = 'crew_1'
export const BOT_ID = 'bot_1'
export const OWNER = { kind: 'owner' as const, ref: 'owner_local' }
export const SECRET = new Uint8Array(32).fill(7)

export interface StartCall {
  spec: SandboxSpec
  at: number
  /** run-spec.json as the sandbox would read it at start. */
  runSpec: RunSpec
  modes: { root: number; dir: number; files: Record<string, number> }
}

/** Records every call; `failStart` makes start throw, `onStart` runs after a successful start. */
export class FakeProvider implements SandboxProvider {
  starts: StartCall[] = []
  stops: SandboxRef[] = []
  volumes: string[] = []
  sandboxes = new Map<string, { ref: SandboxRef; running: boolean }>()
  failStart = false
  onStart: ((ref: SandboxRef, call: StartCall) => void) | null = null
  #n = 0

  async ensureVolume(botId: string): Promise<VolumeRef> {
    this.volumes.push(botId)
    return { crew_id: CREW_ID, bot_id: botId, name: `crew-vol-${botId}` }
  }

  async start(spec: SandboxSpec): Promise<SandboxRef> {
    const at = Date.now()
    if (this.failStart) throw new Error('fake provider: start failed')
    const root = join(spec.run_files_dir, '..')
    const files: Record<string, number> = {}
    for (const f of ['run-spec.json', 'run-token', 'model-token']) {
      files[f] = statSync(join(spec.run_files_dir, f)).mode & 0o777
    }
    const call: StartCall = {
      spec,
      at,
      runSpec: JSON.parse(readFileSync(join(spec.run_files_dir, 'run-spec.json'), 'utf8')) as RunSpec,
      modes: { root: statSync(root).mode & 0o777, dir: statSync(spec.run_files_dir).mode & 0o777, files },
    }
    this.starts.push(call)
    const ref: SandboxRef = { id: `sbx_${++this.#n}`, crew_id: spec.crew_id, bot_id: spec.bot_id, run_id: spec.run_id }
    this.sandboxes.set(ref.id, { ref, running: true })
    this.onStart?.(ref, call)
    return ref
  }

  async status(ref: SandboxRef): Promise<SandboxStatus> {
    const s = this.sandboxes.get(ref.id)
    if (s === undefined) return 'missing'
    return s.running ? 'running' : 'exited'
  }

  async stop(ref: SandboxRef): Promise<void> {
    this.stops.push(ref)
    const s = this.sandboxes.get(ref.id)
    if (s !== undefined) s.running = false
  }

  async list(crewId: string): Promise<SandboxRef[]> {
    return [...this.sandboxes.values()].filter((s) => s.ref.crew_id === crewId).map((s) => s.ref)
  }

  running(): SandboxRef[] {
    return [...this.sandboxes.values()].filter((s) => s.running).map((s) => s.ref)
  }

  startsFor(runId: string): StartCall[] {
    return this.starts.filter((c) => c.spec.run_id === runId)
  }
}

export interface Harness {
  home: string
  store: CrewStore
  tasks: TaskService
  runner: DurableRunner
  provider: FakeProvider
  deps: SupervisorDeps
  config: SupervisorConfig
  createTask(key?: string): string
}

export interface HarnessOptions {
  cap?: number
  pollMs?: number
  concurrency?: number
  tasks?: (svc: TaskService) => TaskService
  provider?: (p: FakeProvider) => SandboxProvider
  /** Register the handlers but leave the runner stopped, to call them by hand. */
  manual?: boolean
}

let keys = 0

export function newTask(): NewTask {
  return {
    assignee_bot_id: BOT_ID,
    title: 'Summarize',
    intent: 'Know the gist.',
    spec: 'Write a summary.',
    inputs: [],
    done_when: [{ check: 'artifact_exists', name: 'summary.md' }],
    authority: { tools: ['web.fetch'], token_cap: 1000, may_delegate: false },
  }
}

// One harness per call, torn down after the test.
export function harnesses(): (opts?: HarnessOptions) => Harness {
  const open: Harness[] = []
  afterEach(async () => {
    for (const h of open.splice(0)) {
      await h.runner.stop()
      h.store.close()
      rmSync(h.home, { recursive: true, force: true })
    }
  })
  return (opts = {}) => {
    const home = mkdtempSync(join(tmpdir(), 'crew-supervisor-'))
    const store = openCrewStore({ home, crewId: CREW_ID })
    const svc = createTaskService(store)
    const cap = opts.cap ?? 4
    svc.ensureCrew({ id: CREW_ID, name: 'Crew', owner: 'owner_local', concurrency_cap: cap })
    svc.ensureBot({
      id: BOT_ID,
      role: 'agent',
      name: 'Researcher',
      mission: 'Find things out.',
      backend: 'claude-code',
      model: 'claude-sonnet',
      permission_profile: { tools: ['web.fetch', 'artifact.write'] },
      volume_ref: 'vol_bot_1',
      created_by: 'owner_local',
    })
    const tasks = opts.tasks ? opts.tasks(svc) : svc
    const provider = new FakeProvider()
    const runner = createDurableRunner(store, {
      owner: 'supervisor-test',
      concurrency: opts.concurrency ?? 4,
      pollMs: opts.pollMs ?? 50,
    })
    const config: SupervisorConfig = {
      crewId: CREW_ID,
      home,
      image: 'crew/agent-runner:dev',
      tokenSecret: SECRET,
      runTokenTtlMs: 3_600_000,
      sandboxUrls: { model: 'http://model.gw:8401', sandbox: 'http://sandbox.gw:8402' },
      concurrencyCap: cap,
      backendEnv: { ANTHROPIC_API_KEY: 'placeholder' },
    }
    const deps: SupervisorDeps = {
      runner,
      tasks,
      store,
      sandboxes: opts.provider ? opts.provider(provider) : provider,
      config,
      backoff: { baseMs: 10, capMs: 40 },
    }
    registerSupervisor(deps)
    if (opts.manual !== true) runner.start()
    const h: Harness = {
      home,
      store,
      tasks: svc,
      runner,
      provider,
      deps,
      config,
      createTask: (key) => svc.createTask(newTask(), OWNER, key ?? `key-${++keys}`).id,
    }
    open.push(h)
    return h
  }
}

/** The fake agent: reports through the Task Service as the Agent Runner would. */
export function report(tasks: TaskService, runId: string, events: RunEventReport['events']) {
  const run = tasks.getRun(runId)
  if (run === null) throw new Error(`no run ${runId}`)
  return tasks.acceptRunReport(runId, { incarnation: run.incarnation, events })
}

export function started(runId: string): RunEventReport['events'][number] {
  return {
    local_seq: 1,
    event: {
      type: 'started',
      session_ref: {
        backend: 'claude-code',
        bot_id: BOT_ID,
        volume_ref: 'crew-vol-bot_1',
        session_id: `sess-${runId}`,
        session_path: `sessions/sess-${runId}`,
      },
    },
  }
}

/** Reports started, stores summary.md, and reports completed with it. */
export function completeRun(tasks: TaskService, runId: string): string {
  const run = tasks.getRun(runId)!
  report(tasks, runId, [started(runId)])
  const art = tasks.storeArtifact({
    taskId: run.task_id,
    runId,
    name: 'summary.md',
    mediaType: 'text/markdown',
    bytes: new TextEncoder().encode('# Summary\n'),
    trust: 'own',
  })
  report(tasks, runId, [{ local_seq: 2, event: { type: 'completed', result: { summary: 'Done.', artifact_ids: [] } } }])
  return art.id
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

export async function until(cond: () => boolean, timeoutMs = 10_000): Promise<void> {
  const end = Date.now() + timeoutMs
  while (!cond()) {
    if (Date.now() > end) throw new Error('until: timed out')
    await sleep(5)
  }
}

/** Waits until no job is left in the store. */
export async function drained(store: CrewStore): Promise<void> {
  await until(() => store.read((r) => r.jobs.list()).length === 0)
}

export function job(kind: string, payload: unknown): Job {
  return {
    id: 0,
    crew_id: CREW_ID,
    kind,
    payload,
    run_at: 0,
    attempts: 1,
    max_attempts: 10,
    lease_owner: 'test',
    lease_until: null,
    last_error: null,
    failed_at: null,
    dedupe_key: null,
    created_at: 0,
  }
}

export function runFilesExist(h: Harness, runId: string): boolean {
  return existsSync(join(h.home, 'crews', CREW_ID, 'runs', runId))
}
