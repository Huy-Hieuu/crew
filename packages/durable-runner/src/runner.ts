import type { CommitSummary, CrewStore, Job } from '@crew/storage'
import type { Backoff } from './backoff.ts'
import { backoffDelay, DEFAULT_BACKOFF } from './backoff.ts'

export interface RunnerOptions {
  owner: string
  concurrency: number
  leaseMs?: number
  // Safety-net poll; 0 or Infinity turns it off.
  pollMs?: number
  now?: () => number
}

export interface JobContext {
  signal: AbortSignal
  extendLease(ms: number): void
}

export type JobHandler = (job: Job, ctx: JobContext) => Promise<void>

export interface RegisterOptions {
  maxAttempts?: number
  backoff?: Backoff
}

export interface DurableRunner {
  register(kind: string, handler: JobHandler, opts?: RegisterOptions): void
  start(): void
  stop(): Promise<void>
  idle(): Promise<void>
}

interface Registration {
  handler: JobHandler
  maxAttempts: number | undefined
  backoff: Backoff
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export function createDurableRunner(store: CrewStore, opts: RunnerOptions): DurableRunner {
  const leaseMs = opts.leaseMs ?? 30_000
  const pollMs = opts.pollMs ?? 5_000
  const now = opts.now ?? Date.now
  const handlers = new Map<string, Registration>()
  const running = new Map<number, Promise<void>>()
  let started = false
  let stopped = false
  let pumpQueued = false
  let unsubscribe: (() => void) | null = null
  let poll: ReturnType<typeof setInterval> | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let timerAt = Infinity

  function active(): boolean {
    return started && !stopped
  }

  // Coalesces wake-ups into one claim on the next microtask: same tick as the commit, never inside it.
  function wake(): void {
    if (pumpQueued || !active()) return
    pumpQueued = true
    queueMicrotask(() => {
      pumpQueued = false
      pump()
    })
  }

  function arm(at: number): void {
    if (!active() || at >= timerAt) return
    if (timer !== null) clearTimeout(timer)
    timerAt = at
    timer = setTimeout(
      () => {
        timer = null
        timerAt = Infinity
        pump()
      },
      Math.max(0, at - now()),
    )
  }

  function onCommit(c: CommitSummary): void {
    if (c.jobsEnqueued > 0) return wake()
    if (c.nextJobAt === null) return
    if (c.nextJobAt <= now()) wake()
    else arm(c.nextJobAt)
  }

  function pump(): void {
    if (!active()) return
    const capacity = opts.concurrency - running.size
    if (capacity > 0) {
      const claimed = store.transact((tx) => tx.jobs.claimDue(now(), opts.owner, leaseMs, capacity))
      // A job this process still runs (its lease ran out and came back to us) is never started twice.
      for (const job of claimed) if (!running.has(job.id)) launch(job)
      if (claimed.length === capacity) return wake()
    }
    if (running.size >= opts.concurrency) return
    const next = store.read((r) => r.jobs.nextDueAt())
    if (next !== null) {
      if (next <= now()) wake()
      else arm(next)
    }
  }

  function launch(job: Job): void {
    const reg = handlers.get(job.kind)
    if (reg === undefined) {
      store.transact((tx) => tx.jobs.fail(job.id, opts.owner, `durable-runner: no handler for job kind "${job.kind}"`))
      return
    }
    const controller = new AbortController()
    let leaseTimer: ReturnType<typeof setTimeout> | null = null
    const watchLease = (until: number): void => {
      if (leaseTimer !== null) clearTimeout(leaseTimer)
      leaseTimer = setTimeout(
        () => controller.abort(new Error('durable-runner: lease lost')),
        Math.max(0, until - now()),
      )
    }
    watchLease(job.lease_until ?? now() + leaseMs)
    const ctx: JobContext = {
      signal: controller.signal,
      extendLease(ms) {
        if (controller.signal.aborted) return
        const until = now() + ms
        if (store.transact((tx) => tx.jobs.extendLease(job.id, opts.owner, until))) watchLease(until)
        else controller.abort(new Error('durable-runner: lease lost'))
      },
    }
    // Registered before the handler starts, so a handler that settles synchronously still leaves its entry.
    const { promise: settled, resolve: settle } = Promise.withResolvers<void>()
    running.set(job.id, settled)
    void (async () => {
      let error: unknown = null
      let ok = false
      try {
        await reg.handler(job, ctx)
        ok = true
      } catch (err) {
        error = err
      }
      clearTimeout(leaseTimer ?? undefined)
      // The handler is done. Leave `running` before the write below: its commit wakes the runner, and a retry that is
      // already due must be launched by that wake, not claimed and skipped as still running.
      if (running.get(job.id) === settled) running.delete(job.id)
      // A lost lease belongs to someone else now: write nothing.
      if (controller.signal.aborted) return
      try {
        if (ok) {
          store.transact((tx) => tx.jobs.complete(job.id, opts.owner))
        } else {
          const max = reg.maxAttempts ?? job.max_attempts
          const text = message(error)
          if (job.attempts >= max) store.transact((tx) => tx.jobs.fail(job.id, opts.owner, text))
          else {
            const at = now() + backoffDelay(job.attempts, reg.backoff)
            store.transact((tx) => tx.jobs.reschedule(job.id, opts.owner, at, text))
          }
        }
      } catch {
        // The lease moved to another owner between the handler's end and this write; that owner settles the job.
      }
    })().finally(() => {
      settle()
      wake()
    })
  }

  return {
    register(kind, handler, ro) {
      handlers.set(kind, { handler, maxAttempts: ro?.maxAttempts, backoff: ro?.backoff ?? DEFAULT_BACKOFF })
    },
    start() {
      if (started) return
      started = true
      unsubscribe = store.onCommit(onCommit)
      if (pollMs > 0 && Number.isFinite(pollMs)) poll = setInterval(pump, pollMs)
      wake()
    },
    async stop() {
      stopped = true
      unsubscribe?.()
      if (poll !== null) clearInterval(poll)
      if (timer !== null) clearTimeout(timer)
      timer = null
      timerAt = Infinity
      while (running.size > 0) await Promise.all(running.values())
    },
    async idle() {
      for (;;) {
        if (running.size === 0 && !pumpQueued) {
          const next = store.read((r) => r.jobs.nextDueAt())
          if (next === null || next > now()) return
        }
        await new Promise((r) => setTimeout(r, 5))
      }
    },
  }
}
