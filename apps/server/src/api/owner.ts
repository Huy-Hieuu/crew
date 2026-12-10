// The owner listener: the Phase 1 owner routes of packages/contracts/openapi/crew-api.yaml, on loopback only.
// Phase 1 has no owner sign-in: the listener serves the one local owner (plan, Phase 1).
import type { IncomingMessage, ServerResponse } from 'node:http'
import { validateNewTask } from '@crew/contracts'
import type { EventPage, TaskPage, TaskView } from '@crew/contracts'
import type { CrewStore } from '@crew/storage'
import type { Actor, TaskService } from '@crew/task-service'
import { HttpError, readJson, sendError, sendFailure, sendJson } from '../http.ts'
import { computeMeasures } from '../measures.ts'
import { streamEvents } from './events.ts'

export interface OwnerApiDeps {
  store: CrewStore
  tasks: TaskService
  crewId: string
  ownerRef: string
  keepAliveMs: number
}

const ID = '([a-z][a-z0-9]*_[A-Za-z0-9_-]+)'
const CREW_TASKS = new RegExp(`^/crews/${ID}/tasks$`)
const CREW_EVENTS = new RegExp(`^/crews/${ID}/events$`)
const TASK = new RegExp(`^/tasks/${ID}$`)
const ARTIFACT_CONTENT = new RegExp(`^/artifacts/${ID}/content$`)
const MAX_BODY = 1024 * 1024

/** An optional integer query parameter within [min, max]. */
function intParam(query: URLSearchParams, name: string, min: number, max: number, fallback: number): number {
  const raw = query.get(name)
  if (raw === null) return fallback
  if (!/^\d+$/.test(raw) || Number(raw) < min || Number(raw) > max) {
    throw new HttpError(400, 'bad_request', `${name} must be an integer from ${min} to ${max}`)
  }
  return Number(raw)
}

function wantsStream(req: IncomingMessage): boolean {
  return (req.headers.accept ?? '').split(',').some((part) => part.trim().split(';')[0] === 'text/event-stream')
}

export function createOwnerApi(deps: OwnerApiDeps): (req: IncomingMessage, res: ServerResponse) => void {
  const { store, tasks } = deps
  const owner: Actor = { kind: 'owner', ref: deps.ownerRef }

  function requireCrew(crew: string): void {
    if (crew !== deps.crewId) throw new HttpError(404, 'not_found', `no crew ${crew}`)
  }

  async function createTask(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const key = req.headers['idempotency-key']
    if (typeof key !== 'string' || key.length < 1 || key.length > 200) {
      throw new HttpError(400, 'bad_request', 'the Idempotency-Key header is required, 1 to 200 characters')
    }
    const body = await readJson(req, MAX_BODY)
    const checked = validateNewTask(body)
    if (!checked.ok) throw new HttpError(400, 'bad_request', checked.errors.join('; '))
    // Both steps are synchronous, so nothing else runs between the look-up and the create.
    const seen = store.read((r) => r.tasks.byIdempotencyKey(key)) !== null
    const task = tasks.createTask(checked.value, owner, key)
    sendJson(res, seen ? 200 : 201, task)
  }

  function listTasks(query: URLSearchParams, res: ServerResponse): void {
    const limit = intParam(query, 'limit', 1, 200, 50)
    const cursor = query.get('cursor')
    if (cursor === '') throw new HttpError(400, 'bad_request', 'cursor must not be empty')
    const page = tasks.listTasks(cursor === null ? { limit: limit + 1 } : { before: cursor, limit: limit + 1 })
    const more = page.length > limit
    const result: TaskPage = { tasks: page.slice(0, limit), next_cursor: more ? page[limit - 1]!.id : null }
    sendJson(res, 200, result)
  }

  function getTask(id: string, res: ServerResponse): void {
    const view = tasks.getTask(id)
    if (view === null) throw new HttpError(404, 'not_found', `no task ${id}`)
    const starts = store.read((r) => view.runs.flatMap((run) => r.modelCalls.forRun(run.id).map((c) => c.started_at)))
    const result: TaskView = { ...view, measures: computeMeasures(view.events, starts) }
    sendJson(res, 200, result)
  }

  function events(req: IncomingMessage, query: URLSearchParams, res: ServerResponse): void {
    let after = intParam(query, 'after', 0, Number.MAX_SAFE_INTEGER, 0)
    if (wantsStream(req)) {
      const last = req.headers['last-event-id']
      if (typeof last === 'string') {
        if (!/^[0-9]+$/.test(last)) throw new HttpError(400, 'bad_request', 'Last-Event-ID must be a seq number')
        after = Number(last)
      }
      streamEvents({ store, tasks, keepAliveMs: deps.keepAliveMs }, res, after)
      return
    }
    const limit = intParam(query, 'limit', 1, 1000, 200)
    const page = tasks.eventsAfter(after, limit)
    const result: EventPage = { events: page, next_after: page.at(-1)?.seq ?? after }
    sendJson(res, 200, result)
  }

  function artifactContent(id: string, res: ServerResponse): void {
    const artifact = store.read((r) => r.artifacts.get(id))
    if (artifact === null) throw new HttpError(404, 'not_found', `no artifact ${id}`)
    const bytes = store.artifacts.get(artifact.storage_ref)
    res.writeHead(200, { 'content-type': artifact.media_type, 'content-length': bytes.byteLength })
    res.end(bytes)
  }

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://owner')
    const path = url.pathname
    const method = req.method ?? 'GET'
    const only = (allowed: string): void => {
      if (method !== allowed) throw new HttpError(405, 'bad_request', `use ${allowed} on ${path}`)
    }
    let m: RegExpExecArray | null
    if ((m = CREW_TASKS.exec(path))) {
      if (method !== 'POST' && method !== 'GET') throw new HttpError(405, 'bad_request', `use GET or POST on ${path}`)
      requireCrew(m[1]!)
      if (method === 'POST') return createTask(req, res)
      return listTasks(url.searchParams, res)
    }
    if ((m = CREW_EVENTS.exec(path))) {
      only('GET')
      requireCrew(m[1]!)
      return events(req, url.searchParams, res)
    }
    if ((m = TASK.exec(path))) {
      only('GET')
      return getTask(m[1]!, res)
    }
    if ((m = ARTIFACT_CONTENT.exec(path))) {
      only('GET')
      return artifactContent(m[1]!, res)
    }
    sendError(res, 404, 'not_found', `no route ${path}`)
  }

  return (req, res) => {
    route(req, res).catch((error: unknown) => sendFailure(res, error))
  }
}
