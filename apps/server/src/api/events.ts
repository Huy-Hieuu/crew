// GET /crews/{crew}/events with `Accept: text/event-stream`: the event stream, always served from the Event table.
// A commit signal only triggers a read of the table after the last sent seq; the stream never holds a second copy.
import type { ServerResponse } from 'node:http'
import type { CrewStore } from '@crew/storage'
import type { TaskService } from '@crew/task-service'

export const KEEP_ALIVE_MS = 15_000
const PAGE = 500

export interface EventStreamDeps {
  store: CrewStore
  tasks: TaskService
  keepAliveMs: number
}

/** Streams every event whose seq is greater than `after`, then each new one as it commits, until the client leaves. */
export function streamEvents(deps: EventStreamDeps, res: ServerResponse, after: number): void {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  })
  res.flushHeaders()

  let cursor = after
  let closed = false
  let reading = false
  let again = false
  let scheduled = false

  const writable = (): Promise<void> => {
    const { promise, resolve } = Promise.withResolvers<void>()
    res.once('drain', resolve)
    res.once('close', resolve)
    return promise
  }

  // One reader at a time, so events go out once and in seq order; a signal during a read asks for one more pass.
  async function drain(): Promise<void> {
    if (reading) {
      again = true
      return
    }
    reading = true
    try {
      do {
        again = false
        for (;;) {
          if (closed) return
          const page = deps.tasks.eventsAfter(cursor, PAGE)
          if (page.length === 0) break
          let chunk = ''
          for (const event of page) chunk += `id: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`
          cursor = page.at(-1)!.seq
          if (!res.write(chunk)) await writable()
          if (page.length < PAGE) break
        }
      } while (again && !closed)
    } catch {
      res.destroy()
    } finally {
      reading = false
    }
  }

  function schedule(): void {
    if (scheduled || closed) return
    scheduled = true
    setImmediate(() => {
      scheduled = false
      void drain()
    })
  }

  const unsubscribe = deps.store.onCommit((summary) => {
    if (summary.lastSeq !== null && summary.lastSeq > cursor) schedule()
  })
  const keepAlive = setInterval(() => res.write(': keep-alive\n\n'), deps.keepAliveMs)
  const close = (): void => {
    if (closed) return
    closed = true
    unsubscribe()
    clearInterval(keepAlive)
  }
  res.once('close', close)
  void drain()
}
