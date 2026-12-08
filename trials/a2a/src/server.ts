import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { AgentCard, GetTaskRequest, Task, TaskState, TaskStatusUpdateEvent, TaskArtifactUpdateEvent } from '@a2a-js/sdk'
import type { Message, SendMessageRequest } from '@a2a-js/sdk'
import {
  AgentEvent,
  DefaultRequestHandler,
  InMemoryTaskStore,
  JsonRpcTransportHandler,
  ServerCallContext,
  validateVersion,
} from '@a2a-js/sdk/server'
import type { AgentExecutor } from '@a2a-js/sdk/server'
import type { JWK } from 'jose'
import { createTokenVerifier, TokenRefusal } from './token.ts'

interface ServerConfig {
  caller_public_key: JWK
}

export type ServerEvent =
  | { event: 'refusal'; reason: string }
  | { event: 'send'; message_id: string; task_id: string; task_count: number }
  | { event: 'state'; task_id: string; state: number }

function record(event: ServerEvent) {
  console.log(JSON.stringify(event))
  process.send?.(event)
}

class TrialStore extends InMemoryTaskStore {
  readonly taskIds = new Set<string>()
  readonly terminalIds = new Set<string>()

  override async save(task: Task, context: ServerCallContext) {
    this.taskIds.add(task.id)
    if (task.status?.state === TaskState.TASK_STATE_COMPLETED && !this.terminalIds.has(task.id)) {
      this.terminalIds.add(task.id)
      task.metadata = { ...task.metadata, terminal_at_ms: Date.now() }
    }
    await super.save(task, context)
    record({ event: 'state', task_id: task.id, state: task.status?.state ?? 0 })
  }
}

// Crew supplies message idempotency; the SDK owns the A2A lifecycle and wire codecs.
class TrialRequestHandler extends DefaultRequestHandler {
  readonly messages = new Map<string, Promise<Task | Message>>()
  readonly store: TrialStore

  constructor(card: AgentCard, store: TrialStore, executor: AgentExecutor) {
    super(card, store, executor)
    this.store = store
  }

  override async sendMessage(params: SendMessageRequest, context: ServerCallContext) {
    const messageId = params.message?.messageId ?? ''
    let pending = this.messages.get(messageId)
    const duplicate = pending !== undefined
    if (!pending) {
      pending = super.sendMessage(params, context)
      this.messages.set(messageId, pending)
    }
    const result = await pending
    if (!('id' in result)) throw new Error('Trial expected a task')
    const response = duplicate ? await this.getTask(GetTaskRequest.fromJSON({ id: result.id }), context) : result
    record({ event: 'send', message_id: messageId, task_id: result.id, task_count: this.store.taskIds.size })
    return response
  }
}

export async function startServer(config: ServerConfig) {
  const store = new TrialStore()
  const executor: AgentExecutor = {
    async execute(context, bus) {
      bus.publish(
        AgentEvent.task(
          Task.fromJSON({
            id: context.taskId,
            contextId: context.contextId,
            status: { state: TaskState.TASK_STATE_SUBMITTED, timestamp: new Date().toISOString() },
          }),
        ),
      )
      await delay(25)
      bus.publish(
        AgentEvent.statusUpdate(
          TaskStatusUpdateEvent.fromJSON({
            taskId: context.taskId,
            contextId: context.contextId,
            status: { state: TaskState.TASK_STATE_WORKING, timestamp: new Date().toISOString() },
          }),
        ),
      )
      // A deterministic fixture, not a model call. Different tasks complete at different poll phases.
      const workMs = 150 + (store.taskIds.size % 5) * 37
      await delay(workMs)
      bus.publish(
        AgentEvent.artifactUpdate(
          TaskArtifactUpdateEvent.fromJSON({
            taskId: context.taskId,
            contextId: context.contextId,
            artifact: {
              artifactId: randomUUID(),
              name: 'summary',
              parts: [{ text: 'Crew B summarized the trial message.', mediaType: 'text/plain' }],
            },
            append: false,
            lastChunk: true,
          }),
        ),
      )
      bus.publish(
        AgentEvent.statusUpdate(
          TaskStatusUpdateEvent.fromJSON({
            taskId: context.taskId,
            contextId: context.contextId,
            status: { state: TaskState.TASK_STATE_COMPLETED, timestamp: new Date().toISOString() },
          }),
        ),
      )
    },
    async cancelTask() {
      throw new Error('Cancellation is outside this trial')
    },
  }
  const server = createServer(async (request, response) => {
    const json = (status: number, value: unknown) => {
      response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value))
    }
    if (request.method === 'GET' && request.url === '/.well-known/agent-card.json') {
      json(200, AgentCard.toJSON(card))
      return
    }
    if (request.method !== 'POST' || request.url !== '/a2a') {
      json(404, { error: 'not_found' })
      return
    }
    try {
      const issuer = await verify(request.headers.authorization)
      const context = new ServerCallContext({
        requestedVersion: request.headers['a2a-version']?.toString(),
        user: { isAuthenticated: true, userName: issuer },
      })
      let body = ''
      for await (const chunk of request) body += chunk.toString()
      let requestId: string | number | null = null
      try {
        const parsed: unknown = JSON.parse(body)
        if (typeof parsed === 'object' && parsed !== null && 'id' in parsed) {
          if (typeof parsed.id === 'string' || typeof parsed.id === 'number') requestId = parsed.id
        }
      } catch {
        // The SDK transport handles malformed JSON below.
      }
      // An absent header means 0.3. This endpoint advertises only 1.0, so the SDK rejects it.
      try {
        validateVersion(context.requestedVersion, card, 'JSONRPC')
      } catch (error) {
        record({ event: 'refusal', reason: 'version_not_supported' })
        json(400, { jsonrpc: '2.0', id: requestId, error: JsonRpcTransportHandler.mapToJSONRPCError(error) })
        return
      }
      const result = await transport.handle(body, context)
      json(200, result)
    } catch (error) {
      if (error instanceof TokenRefusal) {
        record({ event: 'refusal', reason: error.reason })
        response.setHeader('WWW-Authenticate', 'Bearer')
        json(401, { error: error.reason })
      } else {
        json(500, { error: 'trial_server_error' })
      }
    }
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Expected a TCP listener')
  const baseUrl = `http://127.0.0.1:${address.port}`
  const cardUrl = `${baseUrl}/.well-known/agent-card.json`
  const card = AgentCard.fromJSON({
    name: 'Crew B',
    description: 'Protocol trial peer',
    version: '0.0.0',
    supportedInterfaces: [{ url: `${baseUrl}/a2a`, protocolBinding: 'JSONRPC', protocolVersion: '1.0' }],
    capabilities: { streaming: false, pushNotifications: false },
    defaultInputModes: ['text/plain'],
    defaultOutputModes: ['text/plain'],
    skills: [{ id: 'summarize', name: 'Summarize', description: 'Summarize trial text', tags: ['summary'] }],
    securitySchemes: { caller: { httpAuthSecurityScheme: { scheme: 'bearer', bearerFormat: 'JWT' } } },
    securityRequirements: [{ schemes: { caller: { list: [] } } }],
  })
  const verify = createTokenVerifier(config.caller_public_key, 'crew-a', cardUrl)
  const transport = new JsonRpcTransportHandler(new TrialRequestHandler(card, store, executor))
  process.send?.({ event: 'ready', base_url: baseUrl, pid: process.pid })
  process.once('disconnect', () => server.close())
}

if (import.meta.main) {
  process.once('message', (config: ServerConfig) => {
    startServer(config).catch(() => {
      console.error('Crew B startup failed')
      process.exitCode = 1
      process.disconnect?.()
    })
  })
}
