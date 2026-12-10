// The task page's client of the Crew API: the task list, one task, and the event stream with resume.
import type { Event, Task, TaskPage, TaskView } from '@crew/contracts'

export type StreamStatus = 'connecting' | 'live' | 'reconnecting'

export interface TaskApi {
  /** Every task of the Crew, newest first. */
  listTasks(crewId: string): Promise<Task[]>
  /** One task with its runs, events, artifacts and measures. */
  getTask(taskId: string): Promise<TaskView>
  /** Where an artifact's content is served. */
  artifactUrl(artifactId: string): string
  /**
   * Every event of the Crew after `afterSeq`, then each new one as it commits, until the returned function is called.
   * After a dropped connection it reconnects and resumes after the last seq it delivered, so no event is missed or repeated.
   */
  streamEvents(
    crewId: string,
    afterSeq: number,
    onEvent: (event: Event) => void,
    onStatus?: (status: StreamStatus) => void,
  ): () => void
}

/** What an event stream connection reports. `error` means the connection is gone; the caller reconnects. */
export interface StreamHandlers {
  open(): void
  message(data: string): void
  error(): void
}

/** Opens one text/event-stream connection and returns how to close it. */
export type OpenStream = (url: string, handlers: StreamHandlers) => { close(): void }

export interface TaskApiOptions {
  /** Where the Crew API is mounted. The Console's dev server proxies /api to the local Crew server. */
  baseUrl?: string
  fetch?: typeof fetch
  /** Defaults to the browser's EventSource, or to an event stream read over fetch where there is none. */
  openStream?: OpenStream
  /** The first wait before a reconnect. It doubles on each failure, up to 15 s, and starts over once connected. */
  retryMs?: number
}

const MAX_RETRY_MS = 15_000
const PAGE = 200

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** True when the answer did not come from the Crew API: no connection, or a proxy with no server behind it. */
    readonly unreachable: boolean,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

/** One event stream connection through the browser's EventSource. The caller handles reconnects, so it is closed on error. */
export const eventSourceStream: OpenStream = (url, handlers) => {
  const source = new EventSource(url)
  source.onopen = () => handlers.open()
  source.onmessage = (message: MessageEvent<string>) => handlers.message(message.data)
  source.onerror = () => {
    source.close()
    handlers.error()
  }
  return { close: () => source.close() }
}

/** One event stream connection read over fetch, for runtimes without EventSource. Only `data` fields are used. */
export function fetchStream(fetchImpl: typeof fetch = fetch): OpenStream {
  return (url, handlers) => {
    const controller = new AbortController()
    void (async () => {
      try {
        const response = await fetchImpl(url, { headers: { accept: 'text/event-stream' }, signal: controller.signal })
        if (!response.ok || !response.body) throw new Error(`event stream answered ${response.status}`)
        handlers.open()
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
        let buffer = ''
        let data: string[] = []
        for (;;) {
          const { value, done } = await reader.read()
          if (done) break
          buffer += value
          let end: number
          while ((end = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, end).replace(/\r$/, '')
            buffer = buffer.slice(end + 1)
            if (line === '') {
              if (data.length > 0) handlers.message(data.join('\n'))
              data = []
            } else if (line.startsWith('data:')) {
              data.push(line.slice(line[5] === ' ' ? 6 : 5))
            }
          }
        }
        // A frame cut off by the drop is never dispatched; the resume reads it again.
        throw new Error('event stream ended')
      } catch {
        if (!controller.signal.aborted) handlers.error()
      }
    })()
    return { close: () => controller.abort() }
  }
}

export function createTaskApi(options: TaskApiOptions = {}): TaskApi {
  const base = (options.baseUrl ?? '/api').replace(/\/$/, '')
  const fetchImpl = options.fetch ?? ((input, init) => fetch(input, init))
  const openStream =
    options.openStream ?? (typeof EventSource === 'function' ? eventSourceStream : fetchStream(fetchImpl))
  const retryMs = options.retryMs ?? 1000

  async function get<T>(path: string): Promise<T> {
    let response: Response
    try {
      response = await fetchImpl(`${base}${path}`, { headers: { accept: 'application/json' } })
    } catch (error) {
      throw new ApiError(0, 'unreachable', error instanceof Error ? error.message : String(error), true)
    }
    const body: unknown = await response.json().catch(() => undefined)
    if (response.ok && body !== undefined) return body as T
    const error = (body as { error?: { code?: unknown; message?: unknown } } | undefined)?.error
    if (typeof error?.code === 'string' && typeof error.message === 'string') {
      throw new ApiError(response.status, error.code, error.message, false)
    }
    throw new ApiError(response.status, 'unreachable', `${path} answered ${response.status}`, true)
  }

  return {
    async listTasks(crewId) {
      const tasks: Task[] = []
      let cursor: string | null = null
      do {
        const query: string = cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`
        const page: TaskPage = await get<TaskPage>(`/crews/${encodeURIComponent(crewId)}/tasks?limit=${PAGE}${query}`)
        tasks.push(...page.tasks)
        cursor = page.next_cursor
      } while (cursor !== null)
      return tasks
    },

    getTask(taskId) {
      return get<TaskView>(`/tasks/${encodeURIComponent(taskId)}`)
    },

    artifactUrl(artifactId) {
      return `${base}/artifacts/${encodeURIComponent(artifactId)}/content`
    },

    streamEvents(crewId, afterSeq, onEvent, onStatus) {
      let lastSeq = afterSeq
      let wait = retryMs
      let stopped = false
      let connection: { close(): void } | null = null
      let timer: ReturnType<typeof setTimeout> | undefined

      const connect = () => {
        // A new connection asks for what comes after the last delivered event, so a drop leaves no gap.
        const url = `${base}/crews/${encodeURIComponent(crewId)}/events?after=${lastSeq}`
        let failed = false
        connection = openStream(url, {
          open() {
            wait = retryMs
            onStatus?.('live')
          },
          message(data) {
            let event: Event
            try {
              event = JSON.parse(data) as Event
            } catch {
              return
            }
            // The server sends each seq once and in order; a repeat across connections is dropped here all the same.
            if (stopped || typeof event.seq !== 'number' || event.seq <= lastSeq) return
            lastSeq = event.seq
            onEvent(event)
          },
          error() {
            if (stopped || failed) return
            failed = true
            connection?.close()
            onStatus?.('reconnecting')
            timer = setTimeout(connect, wait)
            wait = Math.min(wait * 2, MAX_RETRY_MS)
          },
        })
      }

      onStatus?.('connecting')
      connect()
      return () => {
        stopped = true
        clearTimeout(timer)
        connection?.close()
      }
    },
  }
}
