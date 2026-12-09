// The Agent Runner's event reporter: batches, heartbeats, retries and a bounded buffer for POST /runs/{run}/events
// (design 6.2 and 6.10, docs/contracts/README.md "Run report and idempotency").
import type { RunEvent, RunEventReport } from '@crew/contracts'

/** Sends one report and answers the HTTP status; a rejected promise means the request did not get an answer. */
export interface Transport {
  send(report: RunEventReport): Promise<number>
}

/** Time and timers, injectable so tests can step through batching and heartbeats. */
export interface Clock {
  now(): number
  setTimer(fn: () => void, ms: number): unknown
  clearTimer(timer: unknown): void
}

export const realClock: Clock = {
  now: () => performance.now(),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (timer) => clearTimeout(timer as NodeJS.Timeout),
}

/**
 * Why reporting ended before every event was delivered.
 * `stale` (409) and `ended` (410) come from the server; `rejected` is an answer no retry can change (400, 401, 403, 404);
 * `undeliverable` means no send succeeded within the give-up time.
 */
export type ReportFailure = 'stale' | 'ended' | 'rejected' | 'undeliverable'

export interface ReporterOptions {
  transport: Transport
  incarnation: string
  clock?: Clock
  /** A batch is sent once it holds this many events; default 50. */
  batchSize?: number
  /** A batch is sent this long after its first event; default 200 ms. */
  batchDelayMs?: number
  /** An empty batch is sent after this long without any send; default 5 seconds. */
  heartbeatMs?: number
  /** With no successful send for this long, reporting fails as `undeliverable`; default 10 minutes. */
  giveUpMs?: number
  /** The number of unacknowledged events at which the buffer counts as full; default 10,000. */
  bufferLimit?: number
  /** The first retry delay; default 100 ms. */
  retryMinMs?: number
  /** The longest retry delay; default 2 seconds. */
  retryMaxMs?: number
}

interface Item {
  local_seq: number
  event: RunEvent
  /** Clock time of the push, for the batch timer; never sent. */
  pushedAt: number
}

/** Events sent at once because the hand-off and continue paths wait for them. */
const URGENT: Partial<Record<RunEvent['type'], true>> = { started: true, completed: true, failed: true }

export class Reporter {
  readonly #transport: Transport
  readonly #incarnation: string
  readonly #clock: Clock
  readonly #batchSize: number
  readonly #batchDelayMs: number
  readonly #heartbeatMs: number
  readonly #giveUpMs: number
  readonly #bufferLimit: number
  readonly #retryMinMs: number
  readonly #retryMaxMs: number

  /** Unacknowledged events in order; only an accepted answer removes them, so a retry reuses the same numbers. */
  #items: Item[] = []
  #nextSeq = 1
  #urgentSeq = 0
  #sending = false
  #started = false
  #closed = false
  #heartbeatDue = false
  #retryDue = false
  #retryDelayMs: number
  #batchTimer: unknown = null
  #heartbeatTimer: unknown = null
  #retryTimer: unknown = null
  #giveUpTimer: unknown = null
  #failure: ReportFailure | null = null
  readonly #failed = Promise.withResolvers<ReportFailure>()
  #waiters: (() => void)[] = []

  constructor(opts: ReporterOptions) {
    this.#transport = opts.transport
    this.#incarnation = opts.incarnation
    this.#clock = opts.clock ?? realClock
    this.#batchSize = opts.batchSize ?? 50
    this.#batchDelayMs = opts.batchDelayMs ?? 200
    this.#heartbeatMs = opts.heartbeatMs ?? 5_000
    this.#giveUpMs = opts.giveUpMs ?? 600_000
    this.#bufferLimit = opts.bufferLimit ?? 10_000
    this.#retryMinMs = opts.retryMinMs ?? 100
    this.#retryMaxMs = opts.retryMaxMs ?? 2_000
    this.#retryDelayMs = this.#retryMinMs
  }

  /** Settles when reporting fails for good; it never settles while reporting works. */
  get failed(): Promise<ReportFailure> {
    return this.#failed.promise
  }

  get failure(): ReportFailure | null {
    return this.#failure
  }

  /** Unacknowledged events, including those in flight. */
  get pending(): number {
    return this.#items.length
  }

  isFull(): boolean {
    return this.#items.length >= this.#bufferLimit
  }

  /** Starts reporting with an immediate heartbeat, which tells the server the runner is up and arms the give-up timer. */
  start(): void {
    if (this.#started) return
    this.#started = true
    this.#armGiveUp()
    this.#heartbeatDue = true
    this.#schedule()
  }

  /** Adds an event with the next `local_seq`. Nothing is dropped: the bound only makes `isFull()` true. */
  push(event: RunEvent): void {
    if (this.#failure || this.#closed) return
    const item: Item = { local_seq: this.#nextSeq++, event, pushedAt: this.#clock.now() }
    this.#items.push(item)
    if (URGENT[event.type]) this.#urgentSeq = item.local_seq
    this.#schedule()
  }

  /** Resolves once the buffer is below its bound, or reporting failed or was closed. */
  async waitForRoom(): Promise<void> {
    while (this.isFull() && !this.#failure && !this.#closed) await this.#change()
  }

  /** Sends everything pending at once and resolves true when all of it was accepted, or false when reporting failed. */
  async flush(): Promise<boolean> {
    if (this.#items.length > 0) this.#urgentSeq = this.#items.at(-1)!.local_seq
    this.#schedule()
    while (this.#items.length > 0 && !this.#failure && !this.#closed) await this.#change()
    return this.#failure === null && this.#items.length === 0
  }

  /** Stops every timer; later pushes are ignored and an answer still in flight changes nothing. */
  close(): void {
    this.#closed = true
    for (const timer of [this.#batchTimer, this.#heartbeatTimer, this.#retryTimer, this.#giveUpTimer]) {
      if (timer !== null) this.#clock.clearTimer(timer)
    }
    this.#batchTimer = this.#heartbeatTimer = this.#retryTimer = this.#giveUpTimer = null
    this.#notify()
  }

  #change(): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>()
    this.#waiters.push(resolve)
    return promise
  }

  #notify(): void {
    const waiters = this.#waiters
    this.#waiters = []
    for (const resolve of waiters) resolve()
  }

  #fail(failure: ReportFailure): void {
    if (this.#failure) return
    this.#failure = failure
    this.close()
    this.#failed.resolve(failure)
  }

  #armGiveUp(): void {
    if (this.#giveUpTimer !== null) this.#clock.clearTimer(this.#giveUpTimer)
    this.#giveUpTimer = this.#clock.setTimer(() => {
      this.#giveUpTimer = null
      this.#fail('undeliverable')
    }, this.#giveUpMs)
  }

  #armHeartbeat(): void {
    if (this.#heartbeatTimer !== null) this.#clock.clearTimer(this.#heartbeatTimer)
    this.#heartbeatTimer = this.#clock.setTimer(() => {
      this.#heartbeatTimer = null
      this.#heartbeatDue = true
      this.#schedule()
    }, this.#heartbeatMs)
  }

  /** Decides whether to send now; one request is in flight at a time, so events reach the server in order. */
  #schedule(): void {
    if (!this.#started || this.#closed || this.#sending || this.#retryTimer !== null) return
    const first = this.#items[0]
    if (!first) {
      if (this.#heartbeatDue || this.#retryDue) void this.#send([])
      return
    }
    const waited = this.#clock.now() - first.pushedAt
    if (
      this.#retryDue ||
      this.#heartbeatDue ||
      this.#items.length >= this.#batchSize ||
      this.#urgentSeq >= first.local_seq ||
      waited >= this.#batchDelayMs
    ) {
      void this.#send(this.#items.slice(0, this.#batchSize))
      return
    }
    if (this.#batchTimer === null) {
      this.#batchTimer = this.#clock.setTimer(() => {
        this.#batchTimer = null
        this.#schedule()
      }, this.#batchDelayMs - waited)
    }
  }

  async #send(batch: Item[]): Promise<void> {
    this.#sending = true
    this.#heartbeatDue = false
    this.#retryDue = false
    if (this.#batchTimer !== null) {
      this.#clock.clearTimer(this.#batchTimer)
      this.#batchTimer = null
    }
    const report: RunEventReport = {
      incarnation: this.#incarnation,
      events: batch.map(({ local_seq, event }) => ({ local_seq, event })),
    }
    let status = 0
    try {
      status = await this.#transport.send(report)
    } catch {
      // No answer: the server is down or unreachable. The same events are sent again after a delay.
    }
    this.#sending = false
    if (this.#closed) return
    if (status >= 200 && status < 300) {
      this.#items.splice(0, batch.length)
      this.#retryDelayMs = this.#retryMinMs
      this.#armGiveUp()
      this.#armHeartbeat()
      this.#notify()
      this.#schedule()
    } else if (status === 409) {
      this.#fail('stale')
    } else if (status === 410) {
      this.#fail('ended')
    } else if (status === 400 || status === 401 || status === 403 || status === 404) {
      this.#fail('rejected')
    } else {
      this.#armHeartbeat()
      this.#retryTimer = this.#clock.setTimer(() => {
        this.#retryTimer = null
        this.#retryDue = true
        this.#schedule()
      }, this.#retryDelayMs)
      this.#retryDelayMs = Math.min(this.#retryDelayMs * 2, this.#retryMaxMs)
    }
  }
}

/** The HTTP transport to `<tool_gateway_url>/runs/{run_id}/events`, with the sandbox run token as a bearer. */
export function httpTransport(gatewayUrl: string, runId: string, runToken: string, timeoutMs = 10_000): Transport {
  const url = `${gatewayUrl.replace(/\/+$/, '')}/runs/${encodeURIComponent(runId)}/events`
  return {
    async send(report) {
      const res = await fetch(url, {
        method: 'POST',
        headers: { authorization: `Bearer ${runToken}`, 'content-type': 'application/json' },
        body: JSON.stringify(report),
        signal: AbortSignal.timeout(timeoutMs),
      })
      await res.body?.cancel()
      return res.status
    },
  }
}
