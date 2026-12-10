// The stack the end-to-end test runs against: the fixture site, the stand-in model (not in live mode) and the real
// `serve` command of the Crew server as a child process, in a temporary home with free ports.
//
// | Variable            | Default                         | Meaning                                                   |
// | ------------------- | ------------------------------- | --------------------------------------------------------- |
// | CREW_E2E_MODEL      | stand-in                        | `live` uses the vendor and the owner's Claude Code login  |
// | CREW_E2E_LOGIN_DIR  | ~/.crew/login                   | Live mode: the owner's login directory, linked in         |
// | CREW_E2E_ARTIFACTS  | <tmp>/crew-e2e-artifacts        | Server logs, screenshots and the Playwright trace         |
//
// The `serve` command always uses the Crew crew_local, so the sandbox network, the relay and the bot's volume carry
// the names of the product's local Crew. On a developer machine, stop a running Crew server before running this test.
// Cleanup removes only the sandboxes of this test's runs and never the volume, the network or the relay.
import { execFile, spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import type { NewTask, Task, TaskView } from '@crew/contracts'
import { openCrewStore } from '@crew/storage'
import type { CrewStore } from '@crew/storage'
import { BOT_ID, CREW_ID, loginDir } from '@crew/server/src/bootstrap.ts'
import { DEFAULT_IMAGE } from '@crew/server/src/config.ts'
import { artifactName, startFixtureSite, startStandInModel } from '@crew/testkit'
import type { FixtureSite, StandInModel } from '@crew/testkit'

export { BOT_ID, CREW_ID }

export type Mode = 'stand-in' | 'live'
export const MODE: Mode = process.env.CREW_E2E_MODEL === 'live' ? 'live' : 'stand-in'
export const REPO_ROOT = resolve(import.meta.dirname, '../../..')
export const ARTIFACTS_DIR = resolve(process.env.CREW_E2E_ARTIFACTS ?? join(tmpdir(), 'crew-e2e-artifacts'))
export const IMAGE = process.env.CREW_IMAGE?.trim() || DEFAULT_IMAGE
const SERVER_MAIN = join(REPO_ROOT, 'apps/server/src/main.ts')
/** The server builds the sandbox image when it is missing, which can take minutes on a fresh machine. */
const SERVER_READY_MS = 30 * 60 * 1000
const SERVER_STOP_MS = 60_000

export interface DockerResult {
  code: number
  stdout: string
  stderr: string
}

export function docker(args: string[], timeout = 120_000): Promise<DockerResult> {
  const { promise, resolve } = Promise.withResolvers<DockerResult>()
  execFile('docker', args, { timeout, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
    resolve({
      code: error ? (typeof error.code === 'number' ? error.code : -1) : 0,
      stdout: stdout.trim(),
      stderr: stderr.trim(),
    })
  })
  return promise
}

const dockerAnswers = (await docker(['info', '--format', '{{.ServerVersion}}'], 15_000)).code === 0

/** True when the file must skip: Docker does not answer and this is not CI, where Docker must exist. */
export function skipWithoutDocker(file: string): boolean {
  const skip = !dockerAnswers && !process.env.CI
  if (skip) console.log(`SKIP ${file}: Docker does not answer`)
  return skip
}

export function sleep(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  setTimeout(resolve, ms)
  return promise
}

// Polls: the task and the containers change in the server and in Docker, which give this process no signal to await.
export async function until(cond: () => Promise<boolean>, timeoutMs: number, what: string): Promise<void> {
  const end = Date.now() + timeoutMs
  while (!(await cond())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await sleep(250)
  }
}

/** Container ids and run ids of this Crew's sandboxes; `all` includes stopped ones. */
export async function crewSandboxes(all: boolean): Promise<{ id: string; run_id: string }[]> {
  const out = await docker([
    'ps',
    ...(all ? ['--all'] : []),
    '--filter',
    `label=crew.crew_id=${CREW_ID}`,
    '--filter',
    'label=crew.run_id',
    '--format',
    '{{.ID}}\t{{.Label "crew.run_id"}}',
  ])
  if (out.code !== 0) throw new Error(`docker ps failed: ${out.stderr}`)
  return out.stdout
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => {
      const [id = '', run_id = ''] = line.split('\t')
      return { id, run_id }
    })
}

export interface Stack {
  mode: Mode
  home: string
  /** The owner listener, http://127.0.0.1:<port>. */
  api: string
  ports: { api: number; sandbox: number; model: number }
  site: FixtureSite
  /** Undefined in live mode. */
  model: StandInModel | undefined
  logPath: string
  /** POST /crews/crew_local/tasks with an Idempotency-Key; the task is remembered for cleanup. */
  postTask(body: NewTask, key: string): Promise<{ status: number; task: Task }>
  getTask(id: string): Promise<TaskView>
  /** Polls GET /tasks/{task} until a terminal state. */
  waitForTerminal(id: string, timeoutMs: number): Promise<TaskView>
  /** Remembers a sandbox run id that this test started itself, such as the network probe's, for cleanup. */
  ownRun(runId: string): void
  /** Sandbox logs of every container of this Crew, for a failure message. */
  sandboxLogs(): Promise<string>
  /** The Crew store of the temporary home; the caller closes it. Safe while the server runs (WAL). */
  openStore(): CrewStore
  /** SIGTERM to the server, then its exit. Safe to call twice. */
  stopServer(): Promise<void>
  /** Stops the server and removes this test's sandboxes, the temporary home, the stand-in model and the site. */
  close(): Promise<void>
}

/** Placeholder only, never a real key: the stand-in model accepts any value. */
const STAND_IN_KEY = 'crew-stand-in-placeholder-key'

function serverEnv(home: string, model: StandInModel | undefined): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CREW_HOME: home,
    // Port 0: each listener takes a free port, read back from the server_started log line.
    CREW_API_PORT: '0',
    CREW_SANDBOX_PORT: '0',
    CREW_MODEL_PORT: '0',
    // The fixture site listens on loopback, which web.fetch refuses unless allowed.
    CREW_FETCH_ALLOW_PRIVATE_HOSTS: '127.0.0.1',
  }
  delete env.CREW_ANTHROPIC_UPSTREAM
  delete env.CREW_BACKEND_ENV
  if (model !== undefined) {
    env.CREW_ANTHROPIC_UPSTREAM = model.url
    // CLAUDE_CODE_MAX_RETRIES keeps the CLI from retrying the fail-provider-error script's 529 answers for minutes.
    env.CREW_BACKEND_ENV = JSON.stringify({ ANTHROPIC_API_KEY: STAND_IN_KEY, CLAUDE_CODE_MAX_RETRIES: '1' })
  }
  return env
}

/** Live mode: the owner's login directory, linked as <home>/login so token refreshes land in the real one. */
function linkOwnerLogin(home: string): void {
  const source = resolve(process.env.CREW_E2E_LOGIN_DIR ?? join(homedir(), '.crew', 'login'))
  // Only the file's presence is checked; it is never opened.
  if (!existsSync(join(source, '.credentials.json'))) {
    throw new Error(
      `live mode needs a Claude Code login in ${source}; sign in with npm run login:claude -w apps/server`,
    )
  }
  symlinkSync(source, loginDir(home))
}

interface Started {
  child: ChildProcess
  urls: { api: string; sandbox: string; model: string }
}

async function startServer(home: string, model: StandInModel | undefined, logPath: string): Promise<Started> {
  const log = createWriteStream(logPath, { flags: 'a' })
  const child = spawn(process.execPath, [SERVER_MAIN, 'serve'], {
    cwd: REPO_ROOT,
    env: serverEnv(home, model),
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout!.pipe(log, { end: false })
  child.stderr!.pipe(log, { end: false })
  child.once('exit', () => log.end())

  const { promise, resolve, reject } = Promise.withResolvers<Started['urls']>()
  const timer = setTimeout(
    () => reject(new Error(`the server did not start within ${SERVER_READY_MS} ms`)),
    SERVER_READY_MS,
  )
  createInterface({ input: child.stderr! }).on('line', (line) => {
    if (!line.startsWith('{')) return
    try {
      const entry = JSON.parse(line) as { event?: string; api?: string; sandbox?: string; model?: string }
      if (entry.event === 'server_started' && entry.api && entry.sandbox && entry.model) {
        resolve({ api: entry.api, sandbox: entry.sandbox, model: entry.model })
      }
    } catch {
      // Not a log entry: docker build output or a `crew:` line.
    }
  })
  child.once('exit', (code, signal) => reject(new Error(`the server exited (${code ?? signal}) before it started`)))
  child.once('error', reject)
  try {
    return { child, urls: await promise }
  } catch (error) {
    child.kill('SIGKILL')
    throw new Error(`${(error as Error).message}; see ${logPath}`, { cause: error })
  } finally {
    clearTimeout(timer)
  }
}

/** `name` names the stack's artifact directory, such as `one-task`. */
export async function startStack(name: string): Promise<Stack> {
  const artifacts = join(ARTIFACTS_DIR, name)
  mkdirSync(artifacts, { recursive: true })
  const logPath = join(artifacts, 'server.log')
  const site = await startFixtureSite()
  const model = MODE === 'stand-in' ? await startStandInModel({ script: 'research-one-page' }) : undefined
  const home = mkdtempSync(join(tmpdir(), 'crew-e2e-'))
  if (MODE === 'live') linkOwnerLogin(home)

  const taskIds = new Set<string>()
  const runIds = new Set<string>()
  let started: Started
  try {
    started = await startServer(home, model, logPath)
  } catch (error) {
    await model?.close()
    await site.close()
    rmSync(home, { recursive: true, force: true })
    throw error
  }
  const { child, urls } = started
  const api = urls.api
  const portOf = (url: string) => Number(new URL(url).port)

  let stopping: Promise<void> | null = null
  const stopServer = (): Promise<void> =>
    (stopping ??= (async () => {
      if (child.exitCode !== null || child.signalCode !== null) return
      const exited = once(child, 'exit')
      child.kill('SIGTERM')
      const killer = setTimeout(() => child.kill('SIGKILL'), SERVER_STOP_MS)
      await exited
      clearTimeout(killer)
    })())

  const getTask = async (id: string): Promise<TaskView> => {
    const response = await fetch(`${api}/tasks/${id}`)
    if (response.status !== 200) throw new Error(`GET /tasks/${id} answered ${response.status}`)
    return (await response.json()) as TaskView
  }

  const sandboxLogs = async (): Promise<string> => {
    const lines: string[] = []
    for (const { id, run_id } of await crewSandboxes(true)) {
      const out = await docker(['logs', '--tail', '50', id])
      lines.push(`${run_id} ${id}:\n${out.stdout}\n${out.stderr}`)
    }
    return lines.join('\n')
  }

  const stack: Stack = {
    mode: MODE,
    home,
    api,
    ports: { api: portOf(urls.api), sandbox: portOf(urls.sandbox), model: portOf(urls.model) },
    site,
    model,
    logPath,

    async postTask(body, key) {
      const response = await fetch(`${api}/crews/${CREW_ID}/tasks`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': key },
        body: JSON.stringify(body),
      })
      const answer = (await response.json()) as Task
      if (response.status !== 200 && response.status !== 201) {
        throw new Error(`POST /crews/${CREW_ID}/tasks answered ${response.status}: ${JSON.stringify(answer)}`)
      }
      taskIds.add(answer.id)
      return { status: response.status, task: answer }
    },

    getTask,

    async waitForTerminal(id, timeoutMs) {
      let view: TaskView | undefined
      const terminal = async () => {
        view = await getTask(id)
        return ['completed', 'failed', 'canceled', 'rejected'].includes(view.task.state)
      }
      await until(terminal, timeoutMs, `task ${id} to finish`).catch(async (error: unknown) => {
        const events = JSON.stringify(view?.events.map((e) => e.type))
        throw new Error(
          `${String(error)}\nevents: ${events}\nserver log: ${logPath}\nsandboxes:\n${await sandboxLogs()}`,
        )
      })
      return view!
    },

    ownRun(runId) {
      runIds.add(runId)
    },

    sandboxLogs,

    openStore: () => openCrewStore({ home, crewId: CREW_ID }),

    stopServer,

    async close() {
      if (child.exitCode === null && child.signalCode === null) {
        for (const id of taskIds) {
          const view = await getTask(id).catch(() => undefined)
          for (const run of view?.runs ?? []) runIds.add(run.id)
        }
      }
      await stopServer()
      const leftovers = (await crewSandboxes(true)).filter((s) => runIds.has(s.run_id)).map((s) => s.id)
      if (leftovers.length > 0) await docker(['rm', '--force', ...leftovers])
      if (MODE === 'stand-in') {
        // The CLI wrote into the login directory as the sandbox user, which the host user may not be able to delete.
        await docker([
          'run',
          '--rm',
          '--network',
          'none',
          '--user',
          '10001:10001',
          '--mount',
          `type=bind,source=${loginDir(home)},target=/login`,
          '--entrypoint',
          'find',
          IMAGE,
          '/login',
          '-mindepth',
          '1',
          '-delete',
        ])
      }
      // In live mode <home>/login is a link to the owner's login directory; rmSync removes the link, not its target.
      rmSync(home, { recursive: true, force: true })
      await model?.close()
      await site.close()
    },
  }
  return stack
}

/**
 * The scenario's task: a one-page comparison from the fixture site's pages, done when comparison.md exists.
 * The stand-in model's research-one-page script fetches the /vendor-a page named here and writes the artifact.
 * `marker` is put first in the spec, such as the stand-in model's marker for another script.
 */
export function comparisonTask(site: FixtureSite, marker = ''): NewTask {
  return {
    assignee_bot_id: BOT_ID,
    title: 'Compare the fixture vendors',
    intent: 'Know how Vendor A and Vendor B compare on price and features.',
    spec: `${marker}${marker ? ' ' : ''}Read ${site.url}/vendor-a and ${site.url}/vendor-b, then write a one-page comparison of the two vendors as the artifact ${artifactName}.`,
    inputs: [],
    done_when: [{ check: 'artifact_exists', name: artifactName }],
    authority: { tools: ['web.fetch', 'artifact.write'], token_cap: 200_000, may_delegate: false },
  }
}
