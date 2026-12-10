import http from 'node:http'
import { closeServer, listen } from './http.ts'
import {
  markedScript,
  scripts,
  type ContentBlock,
  type RequestMessage,
  type ScriptName,
  type ScriptReply,
} from './scripts.ts'

export interface StandInRequest {
  path: string
  model: string | null
  offeredTools: string[]
  hasAuthorization: boolean
  at: number
}

export interface UsageTotals {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

export interface StandInModel {
  /** Base URL, set as the Model Gateway's Anthropic upstream or as `ANTHROPIC_BASE_URL`. */
  url: string
  requests(): StandInRequest[]
  /** The sum of the usage in every answer given so far, main and side requests alike. */
  usageTotals(): UsageTotals
  /** Requests that could not be answered as scripted, such as a missing expected tool, in arrival order. */
  problems(): string[]
  close(): Promise<void>
}

/** Fixed, non-zero usage reported in every answer. */
export const answerUsage = {
  input_tokens: 25,
  output_tokens: 7,
  cache_read_input_tokens: 300,
  cache_creation_input_tokens: 40,
} as const

const messagesPath = '/v1/messages'
const countTokensPath = '/v1/messages/count_tokens'
const maxBodyBytes = 32 * 1024 * 1024
const sideModel = /haiku/i

/** The parts of a Messages API request body the stand-in model reads; Claude Code sends valid bodies. */
interface MessagesRequestBody {
  model?: string
  stream?: boolean
  messages?: RequestMessage[]
  tools?: { name?: string }[]
}

class HttpError extends Error {
  readonly status: number
  readonly errorType: string
  constructor(status: number, errorType: string, message: string) {
    super(message)
    this.status = status
    this.errorType = errorType
  }
}

async function readBody(req: http.IncomingMessage): Promise<MessagesRequestBody> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > maxBodyBytes) throw new HttpError(413, 'request_too_large', 'Request body is too large')
    chunks.push(chunk)
  }
  if (size === 0) return {}
  try {
    const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new Error('not an object')
    return body as MessagesRequestBody
  } catch {
    throw new HttpError(400, 'invalid_request_error', 'Request body is not a JSON object')
  }
}

function sendError(res: http.ServerResponse, status: number, errorType: string, message: string): void {
  res
    .writeHead(status, { 'content-type': 'application/json' })
    .end(JSON.stringify({ type: 'error', error: { type: errorType, message } }))
}

function sideReply(): ScriptReply {
  return {
    kind: 'message',
    id: 'msg_stand_in_side',
    content: [{ type: 'text', text: 'Stand-in reply' }],
    stopReason: 'end_turn',
    problem: null,
  }
}

function sendMessage(
  res: http.ServerResponse,
  reply: Extract<ScriptReply, { kind: 'message' }>,
  model: string,
  stream: boolean,
): void {
  const message = {
    id: reply.id,
    type: 'message',
    role: 'assistant',
    model,
    content: reply.content,
    stop_reason: reply.stopReason,
    stop_sequence: null,
    usage: answerUsage,
  }
  if (!stream) {
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(message))
    return
  }
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  const emit = (data: { type: string } & Record<string, unknown>) =>
    res.write(`event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`)
  // Like the real API: output tokens count from zero at the start and arrive cumulatively in message_delta.
  emit({
    type: 'message_start',
    message: { ...message, content: [], stop_reason: null, usage: { ...answerUsage, output_tokens: 0 } },
  })
  reply.content.forEach((block: ContentBlock, index) => {
    emit({
      type: 'content_block_start',
      index,
      content_block: block.type === 'text' ? { type: 'text', text: '' } : { ...block, input: {} },
    })
    emit({
      type: 'content_block_delta',
      index,
      delta:
        block.type === 'text'
          ? { type: 'text_delta', text: block.text }
          : { type: 'input_json_delta', partial_json: JSON.stringify(block.input) },
    })
    emit({ type: 'content_block_stop', index })
  })
  emit({
    type: 'message_delta',
    delta: { stop_reason: reply.stopReason, stop_sequence: null },
    usage: { output_tokens: answerUsage.output_tokens },
  })
  emit({ type: 'message_stop' })
  res.end()
}

/**
 * Starts a stand-in for the part of the Anthropic Messages API that Claude Code uses, playing a fixed script.
 * Main-model requests follow the script, or the script a marker in the prompt names (scriptMarker);
 * side requests (small models such as Haiku) get a minimal valid answer.
 * Authorization values are accepted and never stored or logged.
 */
export async function startStandInModel(opts: { script: ScriptName; port?: number }): Promise<StandInModel> {
  const recorded: StandInRequest[] = []
  const problems: string[] = []
  const totals: UsageTotals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }

  const server = http.createServer(async (req, res) => {
    const path = new URL(req.url ?? '/', 'http://stand-in.invalid').pathname
    const hasAuthorization = req.headers.authorization !== undefined || req.headers['x-api-key'] !== undefined
    let body: MessagesRequestBody
    try {
      body = await readBody(req)
    } catch (error) {
      const failure = error instanceof HttpError ? error : new HttpError(400, 'invalid_request_error', 'Bad request')
      recorded.push({ path, model: null, offeredTools: [], hasAuthorization, at: Date.now() })
      sendError(res, failure.status, failure.errorType, failure.message)
      return
    }
    const model = typeof body.model === 'string' ? body.model : null
    const offeredTools = (body.tools ?? []).flatMap((tool) => (typeof tool.name === 'string' ? [tool.name] : []))
    recorded.push({ path, model, offeredTools, hasAuthorization, at: Date.now() })

    if (req.method === 'POST' && path === countTokensPath) {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ input_tokens: 25 }))
      return
    }
    if (req.method !== 'POST' || path !== messagesPath) {
      sendError(res, 404, 'not_found_error', `The stand-in model does not serve ${req.method} ${path}`)
      return
    }
    if (model === null || !Array.isArray(body.messages)) {
      sendError(res, 400, 'invalid_request_error', 'model and messages are required')
      return
    }
    const script = scripts[markedScript(body.messages) ?? opts.script]
    const reply = sideModel.test(model) ? sideReply() : script({ messages: body.messages, offeredTools })
    if (reply.kind === 'error') {
      sendError(res, reply.status, reply.errorType, reply.message)
      return
    }
    if (reply.problem !== null) problems.push(reply.problem)
    totals.input += answerUsage.input_tokens
    totals.output += answerUsage.output_tokens
    totals.cacheRead += answerUsage.cache_read_input_tokens
    totals.cacheWrite += answerUsage.cache_creation_input_tokens
    sendMessage(res, reply, model, body.stream === true)
  })

  const port = await listen(server, opts.port ?? 0)
  return {
    url: `http://127.0.0.1:${port}`,
    requests: () => recorded.map((request) => ({ ...request, offeredTools: [...request.offeredTools] })),
    usageTotals: () => ({ ...totals }),
    problems: () => [...problems],
    close: () => closeServer(server),
  }
}
