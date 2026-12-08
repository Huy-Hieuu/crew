import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { TaskState } from '@a2a-js/sdk'
import { checkNames } from './client.ts'
import type { ClientReport, TrialCheck } from './client.ts'
import { generateCrewKeys } from './keys.ts'
import type { ServerEvent } from './server.ts'

interface Ready {
  event: 'ready'
  base_url: string
  pid: number
}

function launch(file: string) {
  const child = fork(new URL(file, import.meta.url), [], { execArgv: [], stdio: ['ignore', 'pipe', 'pipe', 'ipc'] })
  const events: ServerEvent[] = []
  let output = ''
  child.stdout?.on('data', (chunk) => (output += chunk.toString()))
  child.stderr?.on('data', (chunk) => (output += chunk.toString()))
  child.on('message', (message: ServerEvent | Ready) => {
    if (message.event !== 'ready') events.push(message)
  })
  const ready = new Promise<Ready>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${file} startup timed out`)), 10_000)
    child.once('error', reject)
    child.once('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`${file} exited with ${code}`))
    })
    child.on('message', (message: ServerEvent | Ready) => {
      if (message.event === 'ready') {
        clearTimeout(timer)
        resolve(message)
      }
    })
  })
  // Attach before initialization so a startup failure cannot become an unhandled rejection.
  ready.catch(() => {})
  return { child, events, ready, output: () => output }
}

async function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return
  const exited = once(child, 'exit')
  child.kill('SIGTERM')
  const timer = setTimeout(() => child.kill('SIGKILL'), 2000)
  await exited
  clearTimeout(timer)
}

export async function runTrial() {
  const checks: TrialCheck[] = []
  let measurements: ClientReport | undefined
  const children: ChildProcess[] = []
  try {
    // Both identities are ephemeral. Private material travels only through local IPC.
    const [crewA, crewB] = await Promise.all([generateCrewKeys(), generateCrewKeys()])
    assert.notDeepEqual(crewA.public_key, crewB.public_key)
    const server = launch('./server.ts')
    children.push(server.child)
    server.child.send({ caller_public_key: crewA.public_key })
    const receiver = await server.ready
    const client = launch('./client.ts')
    children.push(client.child)
    client.child.send({ peer_url: receiver.base_url, private_key: crewA.private_key })
    const caller = await client.ready
    assert.notEqual(caller.pid, receiver.pid)
    assert.notEqual(caller.pid, process.pid)
    assert.notEqual(receiver.pid, process.pid)
    assert.notEqual(caller.base_url, receiver.base_url)
    const response = await fetch(`${caller.base_url}/run`, { method: 'POST', signal: AbortSignal.timeout(30_000) })
    const body = await response.json()
    if (response.status !== 200) throw new Error(`Client trial failed: ${JSON.stringify(body)}`)
    measurements = body as ClientReport
    checks.push(...measurements.checks)
    const sends = server.events.filter((event) => event.event === 'send')
    const first = sends[0]
    assert.ok(first)
    const repeats = sends.filter((event) => event.message_id === first.message_id)
    const duplicateCheck = checks.find((check) => check.name === checkNames[3])!
    duplicateCheck.passed =
      repeats.length === 2 && repeats.every((send) => send.task_id === first.task_id && send.task_count === 1)
    if (!duplicateCheck.passed) duplicateCheck.reason = 'Crew B did not retain exactly one task across duplicate sends'

    const states = server.events.filter((event) => event.event === 'state')
    assert.ok(states.some((event) => event.task_id === first.task_id && event.state === TaskState.TASK_STATE_SUBMITTED))
    assert.ok(states.some((event) => event.task_id === first.task_id && event.state === TaskState.TASK_STATE_WORKING))
    assert.ok(states.some((event) => event.task_id === first.task_id && event.state === TaskState.TASK_STATE_COMPLETED))
    const refusals = ['missing_token', 'invalid_signature', 'wrong_audience', 'expired_token', 'reused_jti']
    const refusalCheck = checks.find((check) => check.name === checkNames[4])!
    refusalCheck.passed = refusals.every(
      (reason) =>
        server.events.some((event) => event.event === 'refusal' && event.reason === reason) &&
        server.output().includes(JSON.stringify({ event: 'refusal', reason })),
    )
    if (!refusalCheck.passed) refusalCheck.reason = 'Crew B did not log every token refusal'
    assert.equal(new Set(sends.map((send) => send.task_id)).size, 21)
    assert.equal(measurements.peer_delays_ms.length, 20)
    assert.ok(measurements.peer_delays_ms.every((value) => Number.isFinite(value) && value >= 0))
    assert.deepEqual(measurements.poll_delays_ms, [10, 20, 40, 80, 100])
    checks.push({ name: 'Peer delay measured over 20 tasks with 10, 20, 40, 80, 100 ms capped backoff', passed: true })
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'Trial failed'
    for (const name of [...checkNames, 'Peer delay measured over 20 tasks']) {
      if (!checks.some((check) => check.name === name)) checks.push({ name, passed: false, reason })
    }
    if (checks.every((check) => check.passed))
      checks.push({ name: 'Process and lifecycle checks', passed: false, reason })
  } finally {
    await Promise.all(children.map(stop))
  }
  return { checks, measurements }
}

if (import.meta.main) {
  const { checks, measurements } = await runTrial()
  for (const check of checks) {
    console.log(`${check.passed ? 'PASS' : 'FAIL'} ${check.name}${check.reason ? `: ${check.reason}` : ''}`)
  }
  if (measurements?.peer_delays_ms.length === 20) {
    const delays = [...measurements.peer_delays_ms].sort((a, b) => a - b)
    const median = (delays[9]! + delays[10]!) / 2
    console.log(
      `PEER_DELAY tasks=20 median_ms=${median} maximum_ms=${delays.at(-1)} backoff_ms=10,20,40,80,100 cap_ms=100`,
    )
  }
  const passed = checks.every((check) => check.passed)
  console.log(`RESULT: ${passed ? 'PASS' : 'FAIL'}`)
  if (!passed) {
    console.log(
      'FALLBACK: implement any missing SDK call directly on the A2A 1.0 JSON-RPC binding; inspect refusal failures before use.',
    )
    process.exitCode = 1
  }
}
