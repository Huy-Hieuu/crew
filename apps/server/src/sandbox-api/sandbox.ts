// The sandbox listener: the Tool Gateway at /mcp and the Agent Runner's POST /runs/{run}/events.
// Reachable only from sandboxes through the relay of the sandbox network; every call needs a sandbox run token.
import type { IncomingMessage, ServerResponse } from 'node:http'
import { validateRunEventReport } from '@crew/contracts'
import type { RunReportAccepted } from '@crew/contracts'
import { verifyRunToken } from '@crew/run-token'
import { TaskServiceError } from '@crew/task-service'
import type { TaskService } from '@crew/task-service'
import type { ServerLogger } from '../log.ts'
import { HttpError, readJson, sendError, sendFailure, sendJson } from '../http.ts'

export interface SandboxApiDeps {
  tokenSecret: Uint8Array
  crewId: string
  tasks: TaskService
  /** The Tool Gateway's MCP handler; it checks the run token itself. */
  mcp: (req: IncomingMessage, res: ServerResponse) => void
  /** Refused run reports are logged with their status and reason, never their body or token. */
  logger?: ServerLogger
  now?: () => number
}

const RUN_EVENTS = /^\/runs\/([a-z][a-z0-9]*_[A-Za-z0-9_-]+)\/events$/
const MAX_REPORT = 8 * 1024 * 1024

export function createSandboxApi(deps: SandboxApiDeps): (req: IncomingMessage, res: ServerResponse) => void {
  const now = deps.now ?? Date.now

  /** 200, or 401 (token), 403 (another run), 409 (stale incarnation), 410 (run ended). */
  async function report(runId: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const token = req.headers.authorization?.match(/^Bearer\s+(\S+)\s*$/i)?.[1]
    if (token === undefined) throw new HttpError(401, 'unauthorized', 'a sandbox run token is required')
    const verified = verifyRunToken(deps.tokenSecret, token, { aud: 'sandbox', now: now() })
    if (!verified.ok) throw new HttpError(401, 'unauthorized', `the run token is refused: ${verified.reason}`)
    const { claims } = verified
    if (claims.run_id !== runId || claims.crew_id !== deps.crewId) {
      throw new HttpError(403, 'forbidden', 'the run token belongs to another run')
    }
    const body = await readJson(req, MAX_REPORT)
    const checked = validateRunEventReport(body)
    if (!checked.ok) throw new HttpError(400, 'bad_request', checked.errors.join('; '))
    // A token is issued for one incarnation; a report for another one comes from a replaced sandbox.
    if (checked.value.incarnation !== claims.incarnation) {
      throw new HttpError(409, 'stale_incarnation', 'the report is not for the incarnation of its run token')
    }
    const result = deps.tasks.acceptRunReport(runId, checked.value)
    if (result.status === 'stale_incarnation') {
      throw new HttpError(409, 'stale_incarnation', 'the run has a newer incarnation')
    }
    if (result.status === 'run_ended') throw new HttpError(410, 'gone', 'the run has ended')
    const answer: RunReportAccepted = { accepted: result.accepted, duplicates: result.duplicates }
    sendJson(res, 200, answer)
  }

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = new URL(req.url ?? '/', 'http://sandbox').pathname
    if (path === '/mcp') return deps.mcp(req, res)
    const m = RUN_EVENTS.exec(path)
    if (m) {
      if (req.method !== 'POST') throw new HttpError(405, 'bad_request', `use POST on ${path}`)
      return report(m[1]!, req, res)
    }
    sendError(res, 404, 'not_found', `no route ${path}`)
  }

  return (req, res) => {
    route(req, res).catch((error: unknown) => {
      if (error instanceof HttpError || error instanceof TaskServiceError) {
        const status = error instanceof HttpError ? error.status : error.code
        deps.logger?.error('sandbox_request_refused', { path: req.url ?? '', status, reason: error.message })
      }
      sendFailure(res, error)
    })
  }
}
