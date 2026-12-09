import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { expect, test } from 'vitest'
import { output, ReportServer, started } from './test-support/fakes.ts'

const child = join(import.meta.dirname, 'test-support', 'signal-child.ts')
const graceMs = 3000

/** Starts the child, waits until its run is under way, sends SIGTERM and answers the exit code and timing. */
async function terminate(server: ReportServer, ready: () => boolean) {
  const proc = spawn(process.execPath, [child], {
    env: { PATH: process.env.PATH, CHILD_SERVER_URL: server.url, CHILD_GRACE_MS: String(graceMs) },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  let stdout = ''
  proc.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk))
  const exited = once(proc, 'exit') as Promise<[number | null, NodeJS.Signals | null]>
  const deadline = performance.now() + 10_000
  while (!(stdout.includes('ready') && ready()) && performance.now() < deadline) await sleep(20)
  expect(stdout).toContain('ready')
  const sentAt = performance.now()
  proc.kill('SIGTERM')
  const [code] = await exited
  return { code, elapsed: performance.now() - sentAt, stdout }
}

test('SIGTERM stops the backend and flushes every event within the grace period', async () => {
  const server = new ReportServer()
  await server.up()
  try {
    const { code, elapsed, stdout } = await terminate(server, () => server.events.length > 0)
    expect(stdout).toContain('stop')
    expect(code).toBe(1)
    expect(elapsed).toBeLessThan(graceMs)
    const expected = [
      started,
      output(1),
      output(2),
      output(3),
      { type: 'failed', error_class: 'interrupted', retry_at: null },
    ]
    expect(server.events).toEqual(expected.map((event, i) => ({ local_seq: i + 1, event })))
  } finally {
    await server.down()
  }
}, 20_000)

test('SIGTERM with the server down stops the backend and exits with code 2 after the grace period', async () => {
  const server = new ReportServer()
  await server.up()
  await server.down()
  const { code, elapsed, stdout } = await terminate(server, () => true)
  expect(stdout).toContain('stop')
  expect(code).toBe(2)
  expect(elapsed).toBeGreaterThanOrEqual(graceMs - 100)
  expect(elapsed).toBeLessThan(graceMs + 3000)
}, 20_000)
