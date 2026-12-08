import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { GetTaskRequest, SendMessageRequest, TaskState } from '@a2a-js/sdk'
import type { Task } from '@a2a-js/sdk'
import { ClientFactory, DefaultAgentCardResolver, JsonRpcTransportFactory } from '@a2a-js/sdk/client'
import type { JWK } from 'jose'
import { generateCrewKeys } from './keys.ts'
import { signToken } from './token.ts'

interface ClientConfig {
  peer_url: string
  private_key: JWK
}

export const checkNames = [
  'Agent Card lists summarize',
  'SendMessage returns TASK_STATE_SUBMITTED before completion',
  'GetTask polling reaches TASK_STATE_COMPLETED with one text artifact',
  'Repeated messageId returns the same task and Crew B holds one task',
  'Missing, unknown-key, wrong-audience, expired and reused tokens are refused and logged',
  'Missing A2A-Version is refused as unsupported 0.3',
] as const

export interface TrialCheck {
  name: string
  passed: boolean
  reason?: string
}

export interface ClientReport {
  checks: TrialCheck[]
  peer_delays_ms: number[]
  poll_delays_ms: number[]
}

async function runClient(config: ClientConfig): Promise<ClientReport> {
  const checks: TrialCheck[] = []
  const peerDelays: number[] = []
  const pollDelays = new Set<number>()
  const cardUrl = `${config.peer_url}/.well-known/agent-card.json`
  const token = () => signToken(config.private_key, 'crew-a', cardUrl)
  const authenticatedFetch: typeof fetch = async (input, init) => {
    const headers = new Headers(init?.headers)
    headers.set('Authorization', `Bearer ${await token()}`)
    return fetch(input, { ...init, headers, signal: init?.signal ?? AbortSignal.timeout(5000) })
  }
  const card = await new DefaultAgentCardResolver().resolve(config.peer_url)
  assert.equal(card.skills.length, 1)
  assert.equal(card.skills[0]?.id, 'summarize')
  checks.push({ name: checkNames[0], passed: true })
  const client = await new ClientFactory({
    transports: [new JsonRpcTransportFactory({ fetchImpl: authenticatedFetch })],
    clientConfig: { polling: true },
  }).createFromAgentCard(card)

  async function send(messageId: string) {
    const result = await client.sendMessage(
      SendMessageRequest.fromJSON({
        message: { messageId, role: 'ROLE_USER', parts: [{ text: 'Summarize this protocol trial.' }] },
        configuration: { returnImmediately: true },
      }),
    )
    assert.ok('id' in result, 'Expected a task, not a direct message')
    return result
  }

  async function poll(id: string) {
    let interval = 10
    const deadline = Date.now() + 5000
    while (Date.now() < deadline) {
      pollDelays.add(interval)
      await delay(interval)
      const task = await client.getTask(GetTaskRequest.fromJSON({ id }))
      const observedAt = Date.now()
      if (task.status?.state === TaskState.TASK_STATE_COMPLETED) {
        assert.equal(task.artifacts.length, 1)
        assert.equal(task.artifacts[0]?.parts[0]?.content?.$case, 'text')
        assert.equal(task.artifacts[0]?.parts[0]?.content?.value, 'Crew B summarized the trial message.')
        const terminalAt: unknown = task.metadata?.terminal_at_ms
        assert.equal(typeof terminalAt, 'number')
        assert.ok(typeof terminalAt === 'number' && terminalAt <= observedAt, 'Missing terminal time from Crew B')
        return { task, peerDelay: observedAt - terminalAt }
      }
      assert.ok(
        task.status?.state === TaskState.TASK_STATE_SUBMITTED || task.status?.state === TaskState.TASK_STATE_WORKING,
        'Unexpected task state',
      )
      interval = Math.min(interval * 2, 100)
    }
    throw new Error('Polling did not complete within five seconds')
  }

  const messageId = randomUUID()
  const submitted = await send(messageId)
  assert.equal(submitted.status?.state, TaskState.TASK_STATE_SUBMITTED)
  assert.equal(submitted.artifacts.length, 0)
  const returnedAt = Date.now()
  checks.push({ name: checkNames[1], passed: true })
  const { task: completed } = await poll(submitted.id)
  assert.ok(Number(completed.metadata?.terminal_at_ms) > returnedAt, 'SendMessage returned after terminal time')
  checks.push({ name: checkNames[2], passed: true })
  // Fresh caller tokens allow the same message id; token replay is a separate refusal.
  const duplicate = await send(messageId)
  assert.equal(duplicate.id, submitted.id)
  checks.push({ name: checkNames[3], passed: true })

  const rawCall = async (authorization: string | undefined, version: string | undefined = '1.0') => {
    const headers = new Headers({ 'Content-Type': 'application/json' })
    if (authorization) headers.set('Authorization', `Bearer ${authorization}`)
    if (version !== '') headers.set('A2A-Version', version)
    const requestId = randomUUID()
    const response = await fetch(`${config.peer_url}/a2a`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: requestId, method: 'GetTask', params: { id: submitted.id } }),
      signal: AbortSignal.timeout(5000),
    })
    return { status: response.status, body: await response.json(), requestId }
  }
  const unknown = await generateCrewKeys()
  const issuedAt = Math.floor(Date.now() / 1000) - 120
  const probes = [
    { token: undefined, reason: 'missing_token' },
    { token: await signToken(unknown.private_key, 'crew-a', cardUrl), reason: 'invalid_signature' },
    { token: await signToken(config.private_key, 'crew-a', `${cardUrl}/wrong`), reason: 'wrong_audience' },
    {
      token: await signToken(config.private_key, 'crew-a', cardUrl, { issuedAt, expiresAt: issuedAt + 60 }),
      reason: 'expired_token',
    },
  ]
  for (const probe of probes) {
    const result = await rawCall(probe.token)
    assert.equal(result.status, 401, probe.reason)
    assert.deepEqual(result.body, { error: probe.reason })
  }
  const reused = await token()
  assert.equal((await rawCall(reused)).status, 200)
  const replay = await rawCall(reused)
  assert.equal(replay.status, 401)
  assert.deepEqual(replay.body, { error: 'reused_jti' })
  checks.push({ name: checkNames[4], passed: true })
  // The SDK always injects its negotiated version, so omit it with a raw negative probe.
  const absentVersion = await rawCall(await token(), '')
  assert.equal(absentVersion.status, 400)
  assert.ok(typeof absentVersion.body === 'object' && absentVersion.body !== null && 'error' in absentVersion.body)
  assert.ok(
    typeof absentVersion.body.error === 'object' &&
      absentVersion.body.error !== null &&
      'code' in absentVersion.body.error,
  )
  assert.equal(absentVersion.body.error.code, -32009)
  assert.ok('id' in absentVersion.body)
  assert.equal(absentVersion.body.id, absentVersion.requestId)
  checks.push({ name: checkNames[5], passed: true })

  for (let index = 0; index < 20; index++) {
    const task: Task = await send(randomUUID())
    assert.equal(task.status?.state, TaskState.TASK_STATE_SUBMITTED)
    peerDelays.push((await poll(task.id)).peerDelay)
  }
  return { checks, peer_delays_ms: peerDelays, poll_delays_ms: [...pollDelays] }
}

async function startClient(config: ClientConfig) {
  const server = createServer(async (request, response) => {
    if (request.method !== 'POST' || request.url !== '/run') {
      response.writeHead(404).end()
      return
    }
    try {
      const report = await runClient(config)
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(report))
    } catch (error) {
      response
        .writeHead(500, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ error: error instanceof Error ? error.message : 'Client failed' }))
    }
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Expected a TCP listener')
  process.send?.({ event: 'ready', base_url: `http://127.0.0.1:${address.port}`, pid: process.pid })
  process.once('disconnect', () => server.close())
}

if (import.meta.main) {
  process.once('message', (config: ClientConfig) => {
    startClient(config).catch(() => {
      console.error('Crew A startup failed')
      process.exitCode = 1
      process.disconnect?.()
    })
  })
}
