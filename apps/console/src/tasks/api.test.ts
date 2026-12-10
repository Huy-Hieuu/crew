import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Event, TaskView } from '@crew/contracts'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ApiError, createTaskApi, fetchStream, type StreamStatus, type TaskApi } from './api'
import { CREW, artifact, events, measures, task } from './fixture'

const older = { ...task, id: 'task_a0', title: 'Older' }
const view: TaskView = { task, runs: [], events, artifacts: [artifact], measures }

/** A small Crew API: two pages of tasks, one task, and an event stream whose first connection drops mid-way. */
class FakeCrew {
  server: Server
  /** The `after` and Last-Event-ID of each stream connection. */
  streams: { after: string | null; lastEventId: string | undefined }[] = []
  /** The first connection sends this many events, waits for `dropWhen`, sends half of the next frame and drops. */
  dropAfter = 5
  dropWhen: Promise<void> = Promise.resolve()

  constructor() {
    this.server = createServer((req, res) => this.route(req, res))
  }

  async listen(): Promise<string> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve))
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`
  }

  async close(): Promise<void> {
    this.server.closeAllConnections()
    await new Promise((resolve) => this.server.close(resolve))
  }

  private json(res: ServerResponse, status: number, body: unknown) {
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(body))
  }

  private route(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://crew')
    if (url.pathname === `/crews/${CREW}/tasks`) {
      const cursor = url.searchParams.get('cursor')
      return this.json(
        res,
        200,
        cursor === null ? { tasks: [task], next_cursor: task.id } : { tasks: [older], next_cursor: null },
      )
    }
    if (url.pathname === `/tasks/${task.id}`) return this.json(res, 200, view)
    if (url.pathname.startsWith('/tasks/')) {
      return this.json(res, 404, { error: { code: 'not_found', message: `no task ${url.pathname.slice(7)}` } })
    }
    if (url.pathname === `/crews/${CREW}/events` && req.headers.accept === 'text/event-stream') {
      return void this.stream(req, res, url)
    }
    res.writeHead(500)
    res.end()
  }

  private async stream(req: IncomingMessage, res: ServerResponse, url: URL) {
    const lastEventId = req.headers['last-event-id']
    this.streams.push({ after: url.searchParams.get('after'), lastEventId: lastEventId as string | undefined })
    const after = Number(lastEventId ?? url.searchParams.get('after') ?? 0)
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    const frame = (event: Event) => `id: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`
    const pending = events.filter((event) => event.seq > after)
    if (this.streams.length === 1) {
      res.write(': hello\n\n' + pending.slice(0, this.dropAfter).map(frame).join(''))
      await this.dropWhen
      res.write(frame(pending[this.dropAfter]!).slice(0, 40))
      res.destroy()
      return
    }
    res.write(pending.map(frame).join(''))
  }
}

let crew: FakeCrew
let api: TaskApi

beforeEach(async () => {
  crew = new FakeCrew()
  const baseUrl = await crew.listen()
  api = createTaskApi({ baseUrl, openStream: fetchStream(fetch), retryMs: 10 })
})

afterEach(() => crew.close())

/** Resolves once `count` events arrived. */
function collect(count: number) {
  const seen: Event[] = []
  let resolve = () => {}
  const promise = new Promise<void>((done) => (resolve = done))
  const onEvent = (event: Event) => {
    seen.push(event)
    if (seen.length === count) resolve()
  }
  return { seen, onEvent, done: promise }
}

describe('TaskApi against a local Crew API', () => {
  it('lists every page of tasks, newest first as the server sends them', async () => {
    expect((await api.listTasks(CREW)).map((t) => t.id)).toEqual([task.id, older.id])
  })

  it('reads one task and reports an API error with its code', async () => {
    expect(await api.getTask(task.id)).toEqual(view)
    const error = await api.getTask('task_zz').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ status: 404, code: 'not_found', unreachable: false })
  })

  it('reports a server that does not answer as unreachable', async () => {
    const down = createTaskApi({ baseUrl: 'http://127.0.0.1:9' })
    await expect(down.listTasks(CREW)).rejects.toMatchObject({ code: 'unreachable', unreachable: true })
    await expect(api.listTasks('crew_other')).rejects.toMatchObject({ status: 500, unreachable: true })
  })

  it('streams events after the given seq', async () => {
    crew.dropAfter = events.length
    crew.dropWhen = new Promise(() => {})
    const { seen, onEvent, done } = collect(events.length - 3)
    const stop = api.streamEvents(CREW, 3, onEvent)
    await done
    stop()
    expect(seen.map((e) => e.seq)).toEqual(events.slice(3).map((e) => e.seq))
    expect(crew.streams).toEqual([{ after: '3', lastEventId: undefined }])
  })

  it('resumes a dropped stream after the last seq, without a gap or a duplicate', async () => {
    const firstPart = collect(crew.dropAfter)
    const all = collect(events.length)
    crew.dropWhen = firstPart.done
    const statuses: StreamStatus[] = []
    const stop = api.streamEvents(
      CREW,
      0,
      (event) => {
        firstPart.onEvent(event)
        all.onEvent(event)
      },
      (status) => statuses.push(status),
    )
    await all.done
    stop()

    expect(all.seen.map((e) => e.seq)).toEqual(events.map((e) => e.seq))
    expect(all.seen).toEqual(events)
    expect(crew.streams.map((s) => s.after)).toEqual(['0', String(crew.dropAfter)])
    expect(statuses).toEqual(['connecting', 'live', 'reconnecting', 'live'])
  })

  it('links an artifact to its content', () => {
    expect(api.artifactUrl(artifact.id)).toMatch(/\/artifacts\/artifact_n1\/content$/)
    expect(createTaskApi().artifactUrl(artifact.id)).toBe('/api/artifacts/artifact_n1/content')
  })
})
