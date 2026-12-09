// The Claude Code Execution Backend (design 6.3): runs `claude` headless inside the sandbox, with built-in tools off,
// tools only from the Tool Gateway and model calls only through the Model Gateway.
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Capabilities, ExecutionBackend, RunEvent, RunSpec, SendResult, SessionRef } from '@crew/contracts'
import { buildArgs, buildEnv, type ClaudeCodeOptions } from './args.ts'
import { buildBrief, RESUME_PROMPT } from './brief.ts'
import type { ProcessExit } from './errors.ts'
import { createParser } from './parse.ts'

/** The runtime id in the package manifest and in every SessionRef this backend makes. */
export const BACKEND_ID = 'claude-code'

/**
 * What the trial proved, per the capabilities table of docs/contracts/README.md.
 * Interrupt stays false: SIGKILL proved loss, not a graceful end of turn, so `interrupt()` is best effort only.
 */
export const CAPABILITIES: Readonly<Capabilities> = Object.freeze({
  resume: true,
  interrupt: false,
  approvals: 'gateway',
  usage: 'events',
  messages: false,
})

interface CliProcess {
  child: ChildProcess
  ref: SessionRef
  exit: Promise<ProcessExit>
  stoppedBy?: 'stop' | 'interrupt'
  read: boolean
}

/**
 * The transcript directory relative to the bot volume: the CLI writes `<config>/projects/<escaped cwd>/<id>.jsonl`,
 * and `<config>/projects` links to the volume's `projects` (docs/trials/backend-claude-code.md, "Mounts and isolation").
 */
export function sessionPath(workspacePath: string): string {
  return `projects/${workspacePath.replace(/[^a-zA-Z0-9]/g, '-')}`
}

export function createClaudeCodeBackend(opts: ClaudeCodeOptions): ExecutionBackend {
  const processes = new Map<string, CliProcess>()
  const stopGraceMs = opts.stopGraceMs ?? 10_000

  function sessionRef(run: RunSpec, sessionId: string): SessionRef {
    return {
      backend: BACKEND_ID,
      bot_id: run.bot_id,
      volume_ref: run.volume_ref,
      session_id: sessionId,
      session_path: sessionPath(run.workspace_path),
    }
  }

  async function launch(run: RunSpec, prompt: string, sessionId: string, resume: boolean): Promise<SessionRef> {
    const existing = processes.get(sessionId)
    if (existing && running(existing)) {
      throw new Error('The session already has a running CLI process')
    }
    const child = spawn(opts.bin ?? 'claude', buildArgs(opts, run, prompt, { sessionId, resume }), {
      cwd: run.workspace_path,
      env: buildEnv(opts),
      // stderr carries raw diagnostics that may name local paths or account state, so it is never read or logged.
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const exit = Promise.withResolvers<ProcessExit>()
    const entry: CliProcess = { child, ref: sessionRef(run, sessionId), read: false, exit: exit.promise }
    child.once('close', (code, signal) => exit.resolve({ code, signal, stoppedBy: entry.stoppedBy }))
    try {
      await once(child, 'spawn')
    } catch {
      throw new Error('The Claude Code CLI could not be started')
    }
    // A later error, such as a failed kill, must not crash the Agent Runner; the exit promise still settles on close.
    child.on('error', () => {})
    processes.set(sessionId, entry)
    return entry.ref
  }

  function find(session: SessionRef): CliProcess {
    const entry = processes.get(session.session_id)
    if (!entry || session.backend !== BACKEND_ID) throw new Error('Unknown Claude Code session')
    return entry
  }

  return {
    describe() {
      return { ...CAPABILITIES }
    },

    start(run) {
      return launch(run, buildBrief(run.brief), randomUUID(), false)
    },

    resume(session, run) {
      if (session.backend !== BACKEND_ID || session.bot_id !== run.bot_id || session.volume_ref !== run.volume_ref) {
        return Promise.reject(new Error('The session belongs to another backend, bot or volume'))
      }
      return launch(run, RESUME_PROMPT, session.session_id, true)
    },

    async send(): Promise<SendResult> {
      // Messages to a running task come in Phase 3; describe() says messages: false.
      return 'refused'
    },

    async interrupt(session) {
      const entry = find(session)
      if (!running(entry)) return
      entry.stoppedBy ??= 'interrupt'
      entry.child.kill('SIGINT')
    },

    async stop(session) {
      const entry = find(session)
      if (running(entry)) {
        entry.stoppedBy = 'stop'
        entry.child.kill('SIGTERM')
        const ac = new AbortController()
        const exited = await Promise.race([
          entry.exit.then(() => true),
          sleep(stopGraceMs, false, { signal: ac.signal }).catch(() => false),
        ])
        ac.abort()
        if (!exited) entry.child.kill('SIGKILL')
      }
      await entry.exit
    },

    events(session) {
      const entry = find(session)
      if (entry.read) throw new Error('The events of this session are already being read')
      entry.read = true
      return stream(entry)
    },
  }
}

function running(entry: CliProcess) {
  return entry.child.exitCode === null && entry.child.signalCode === null
}

async function* stream(entry: CliProcess): AsyncGenerator<RunEvent> {
  const parser = createParser({
    sessionId: entry.ref.session_id,
    sessionRef: (sessionId) => ({ ...entry.ref, session_id: sessionId }),
  })
  const stdout = entry.child.stdout
  if (stdout) {
    for await (const line of createInterface({ input: stdout, crlfDelay: Infinity })) yield* parser.line(line)
  }
  yield* parser.end(await entry.exit)
}
