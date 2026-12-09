// One attempt inside the sandbox: start or resume the backend session from the run spec and pump its events into the
// reporter (design 4.2 core part 4, the Runtime; design 7.2 for buffering and retrying while the server is down).
import type { ExecutionBackend, RunEvent, RunSpec, SessionRef } from '@crew/contracts'
import type { ReportFailure, Reporter } from './reporter.ts'

/** 0 after `completed` was delivered, 1 after `failed` was delivered, 2 when the report could not be delivered, 3 for a stale or ended run. */
export type ExitCode = 0 | 1 | 2 | 3

export const EXIT_CODE: Readonly<Record<ReportFailure, ExitCode>> = {
  stale: 3,
  ended: 3,
  rejected: 2,
  undeliverable: 2,
}

export interface RunOptions {
  spec: RunSpec
  /** Creates the backend; a rejection is reported as a `failed` event. */
  backend: () => Promise<ExecutionBackend>
  reporter: Reporter
  /** Aborted on SIGTERM: the runner stops the backend, flushes within the grace period and exits. */
  signal?: AbortSignal
  /** How long a stop may take, including the final flush after SIGTERM; default 10 seconds. */
  graceMs?: number
}

type Step =
  | { kind: 'event'; result: IteratorResult<RunEvent> }
  | { kind: 'error' }
  | { kind: 'signal' }
  | { kind: 'report'; failure: ReportFailure }
  | { kind: 'grace' }
  | { kind: 'room' }

function aborted(signal: AbortSignal | undefined): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  if (signal?.aborted) resolve()
  else signal?.addEventListener('abort', () => resolve(), { once: true })
  return promise
}

function sleep(ms: number): { done: Promise<void>; cancel: () => void } {
  const { promise, resolve } = Promise.withResolvers<void>()
  const timer = setTimeout(resolve, ms)
  return { done: promise, cancel: () => clearTimeout(timer) }
}

/** Runs one backend session to its end and answers the exit code; never throws. */
export async function runAgent(opts: RunOptions): Promise<ExitCode> {
  const { spec, reporter } = opts
  const graceMs = opts.graceMs ?? 10_000
  const onSignal = aborted(opts.signal).then((): Step => ({ kind: 'signal' }))
  const onFailure = reporter.failed.then((failure): Step => ({ kind: 'report', failure }))
  const timers: (() => void)[] = []
  reporter.start()

  let backend: ExecutionBackend | null = null
  let session: SessionRef | null = null
  let terminal: 'completed' | 'failed' | null = null
  let stopping: Promise<void> | null = null
  let graceEnd: Promise<Step> | null = null

  const stop = (): Promise<void> => {
    if (backend && session && !stopping) {
      const { done, cancel } = sleep(graceMs)
      timers.push(cancel)
      stopping = Promise.race([backend.stop(session).catch(() => {}), done])
    }
    return stopping ?? Promise.resolve()
  }

  try {
    try {
      backend = await opts.backend()
      session = spec.resume_session ? await backend.resume(spec.resume_session, spec) : await backend.start(spec)
    } catch {
      // The backend could not be created or could not start its session; no raw error text goes into an event.
      reporter.push({ type: 'failed', error_class: 'sandbox_failed', retry_at: null })
      terminal = 'failed'
    }

    if (backend && session) {
      const events = backend.events(session)[Symbol.asyncIterator]()
      const pull = () =>
        events.next().then(
          (result): Step => ({ kind: 'event', result }),
          (): Step => ({ kind: 'error' }),
        )
      const halt = () => Promise.race([onFailure, signalled ? graceEnd! : onSignal])
      let interrupted = false
      let signalled = false
      let next = pull()
      // A step that arrived while the loop waited for room in the buffer, handled before the next event.
      let held: Step | null = null
      for (;;) {
        const step = held ?? (await Promise.race([next, halt()]))
        held = null
        if (step.kind === 'report') {
          await stop()
          return EXIT_CODE[step.failure]
        }
        if (step.kind === 'signal') {
          // Keep reading after the stop, so the events the backend sends while it ends still reach the server.
          signalled = true
          const { done, cancel } = sleep(graceMs)
          timers.push(cancel)
          graceEnd = done.then((): Step => ({ kind: 'grace' }))
          void stop()
          continue
        }
        if (step.kind === 'grace') break
        if (step.kind === 'error') {
          if (!terminal) reporter.push({ type: 'failed', error_class: 'protocol_error', retry_at: null })
          terminal ??= 'failed'
          break
        }
        if (step.kind === 'room') continue
        if (step.result.done) break
        const event = step.result.value
        reporter.push(event)
        if (event.type === 'completed' || event.type === 'failed') terminal ??= event.type
        if (reporter.isFull()) {
          // Design 8: with the server unreachable, stop producing instead of dropping events, and keep retrying.
          if (!interrupted) {
            interrupted = true
            await backend.interrupt(session).catch(() => {})
          }
          const room = reporter.waitForRoom().then((): Step => ({ kind: 'room' }))
          const waited = await Promise.race([room, halt()])
          if (waited.kind !== 'room') held = waited
        }
        next = pull()
      }
      if (!terminal) {
        // The stream ended without a final event: after SIGTERM that is an interruption, otherwise a broken backend.
        reporter.push({ type: 'failed', error_class: signalled ? 'interrupted' : 'protocol_error', retry_at: null })
        terminal = 'failed'
      }
      if (signalled) {
        const flushed = await Promise.race([reporter.flush(), graceEnd!.then(() => false)])
        if (reporter.failure) return EXIT_CODE[reporter.failure]
        return flushed ? (terminal === 'completed' ? 0 : 1) : 2
      }
    }

    const delivered = await Promise.race([reporter.flush(), onSignal.then(() => false)])
    if (!delivered) {
      if (reporter.failure) {
        await stop()
        return EXIT_CODE[reporter.failure]
      }
      // SIGTERM while waiting for the final delivery: one more bounded attempt.
      const { done, cancel } = sleep(graceMs)
      timers.push(cancel)
      const flushed = await Promise.race([reporter.flush(), done.then(() => false)])
      if (!flushed) return reporter.failure ? EXIT_CODE[reporter.failure] : 2
    }
    return terminal === 'completed' ? 0 : 1
  } finally {
    await stop()
    reporter.close()
    for (const cancel of timers) cancel()
  }
}

/** Aborts the returned signal on SIGTERM or SIGINT, the way the Sandbox Provider stops a sandbox. */
export function abortOnTermination(): AbortSignal {
  const controller = new AbortController()
  const abort = () => controller.abort()
  process.once('SIGTERM', abort)
  process.once('SIGINT', abort)
  return controller.signal
}
