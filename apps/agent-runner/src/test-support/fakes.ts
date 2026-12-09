// Test doubles for the Agent Runner: a stepped clock, a scripted backend and a local report server that can fail on purpose.
import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { ExecutionBackend, RunEvent, RunEventReport, RunSpec, SessionRef } from '@crew/contracts'
import type { Clock } from '../reporter.ts'

/** A clock that moves only when the test advances it, running due timers in time order. */
export class FakeClock implements Clock {
  time = 0
  #nextId = 1
  #timers = new Map<number, { at: number; fn: () => void }>()

  now(): number {
    return this.time
  }

  setTimer(fn: () => void, ms: number): unknown {
    const id = this.#nextId++
    this.#timers.set(id, { at: this.time + Math.max(0, ms), fn })
    return id
  }

  clearTimer(timer: unknown): void {
    this.#timers.delete(timer as number)
  }

  /** Moves time forward by `ms`, firing each due timer and letting promise callbacks settle after each one. */
  async advance(ms: number): Promise<void> {
    const end = this.time + ms
    await settle()
    for (;;) {
      let due: [number, { at: number; fn: () => void }] | undefined
      for (const entry of this.#timers) {
        if (entry[1].at <= end && (!due || entry[1].at < due[1].at)) due = entry
      }
      if (!due) break
      this.#timers.delete(due[0])
      this.time = due[1].at
      due[1].fn()
      await settle()
    }
    this.time = end
  }
}

/** Lets pending promise callbacks and I/O callbacks run. */
export async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
}

export const spec: RunSpec = {
  crew_id: 'crew_test',
  bot_id: 'bot_test',
  task_id: 'task_test',
  run_id: 'run_test',
  attempt: 1,
  incarnation: 'inc_test',
  backend: 'fake',
  model: 'stand-in',
  brief: {
    title: 'Test',
    intent: 'Test the Agent Runner',
    spec: 'Report every event.',
    inputs: [],
    done_when: [{ check: 'statement', text: 'Every event arrived.' }],
    authority: { tools: [], token_cap: 1000, may_delegate: false },
  },
  volume_ref: 'vol_test',
  workspace_path: '/bot/workspace',
  model_gateway_url: 'http://127.0.0.1:9',
  tool_gateway_url: 'http://127.0.0.1:9',
  max_turns: 4,
  resume_session: null,
}

export const sessionRef: SessionRef = {
  backend: 'fake',
  bot_id: 'bot_test',
  volume_ref: 'vol_test',
  session_id: 'session-1',
  session_path: 'projects/session-1',
}

export const started: RunEvent = { type: 'started', session_ref: sessionRef }
export const completed: RunEvent = { type: 'completed', result: { summary: 'done', artifact_ids: [] } }
export const output = (n: number): RunEvent => ({ type: 'output', text: `line ${n}` })

/**
 * A backend whose session yields the events the test emits. `stop()` and `interrupt()` end the session with
 * `failed`/`interrupted` after any events still queued, as the Claude Code backend does. With `endless`, the session yields outputs as fast as read.
 */
export class FakeBackend implements ExecutionBackend {
  calls: string[] = []
  /** The number of events the session had yielded when `interrupt()` was called. */
  yieldedAtInterrupt = -1
  yielded = 0
  readonly #queue: RunEvent[] = []
  #ended = false
  #wake: (() => void) | null = null
  readonly #endless: boolean

  constructor(opts: { endless?: boolean } = {}) {
    this.#endless = opts.endless ?? false
  }

  emit(...events: RunEvent[]): void {
    this.#queue.push(...events)
    this.#wake?.()
  }

  end(): void {
    this.#ended = true
    this.#wake?.()
  }

  #finish(): void {
    if (this.#ended) return
    this.emit({ type: 'failed', error_class: 'interrupted', retry_at: null })
    this.end()
  }

  describe() {
    return { resume: true, interrupt: true, approvals: 'none' as const, usage: 'events' as const, messages: false }
  }

  async start(): Promise<SessionRef> {
    this.calls.push('start')
    return sessionRef
  }

  async resume(session: SessionRef): Promise<SessionRef> {
    this.calls.push('resume')
    return session
  }

  async send(): Promise<'refused'> {
    return 'refused'
  }

  async interrupt(): Promise<void> {
    this.calls.push('interrupt')
    if (this.yieldedAtInterrupt < 0) this.yieldedAtInterrupt = this.yielded
    this.#finish()
  }

  async stop(): Promise<void> {
    this.calls.push('stop')
    this.#finish()
  }

  async *events(): AsyncGenerator<RunEvent> {
    for (;;) {
      const event = this.#queue.shift()
      if (event) {
        this.yielded++
        yield event
        continue
      }
      if (this.#ended) return
      if (this.#endless) {
        this.yielded++
        yield output(this.yielded)
        continue
      }
      const { promise, resolve } = Promise.withResolvers<void>()
      this.#wake = resolve
      await promise
      this.#wake = null
    }
  }
}

export interface ReceivedReport {
  report: RunEventReport
  authorization: string | undefined
}

/**
 * A local stand-in for the sandbox listener's POST /runs/{run}/events. It records every report and answers with
 * `status()`, 200 by default. `down()` closes the port so connections are refused; `up()` listens on it again.
 */
export class ReportServer {
  readonly received: ReceivedReport[] = []
  status: (report: RunEventReport) => number = () => 200
  port = 0
  #server: Server | null = null

  get url(): string {
    return `http://127.0.0.1:${this.port}`
  }

  /** Events after deduplication by `local_seq`, in arrival order, as the Task Service accepts them. */
  get events(): { local_seq: number; event: RunEvent }[] {
    const seen = new Set<number>()
    const events: { local_seq: number; event: RunEvent }[] = []
    for (const { report } of this.received) {
      for (const item of report.events) {
        if (seen.has(item.local_seq)) continue
        seen.add(item.local_seq)
        events.push(item)
      }
    }
    return events
  }

  async up(): Promise<void> {
    const server = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () => {
        const report = JSON.parse(Buffer.concat(chunks).toString('utf8')) as RunEventReport
        const status = this.status(report)
        if (status >= 200 && status < 300) {
          this.received.push({ report, authorization: req.headers.authorization })
        }
        res.writeHead(status, { 'content-type': 'application/json' }).end('{}')
      })
    })
    server.keepAliveTimeout = 0
    server.listen(this.port, '127.0.0.1')
    await once(server, 'listening')
    this.port = (server.address() as AddressInfo).port
    this.#server = server
  }

  async down(): Promise<void> {
    const server = this.#server
    if (!server) return
    this.#server = null
    server.closeAllConnections()
    server.close()
    await once(server, 'close')
  }
}
