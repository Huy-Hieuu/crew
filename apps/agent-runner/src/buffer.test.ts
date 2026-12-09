import { setTimeout as sleep } from 'node:timers/promises'
import { expect, test } from 'vitest'
import { httpTransport, Reporter } from './reporter.ts'
import { runAgent } from './run.ts'
import { FakeBackend, output, ReportServer, spec } from './test-support/fakes.ts'

test('with a bound of 100 and the server down, the backend is interrupted when the buffer fills and no event is lost', async () => {
  const server = new ReportServer()
  await server.up()
  await server.down()
  const backend = new FakeBackend({ endless: true })
  const reporter = new Reporter({
    transport: httpTransport(server.url, spec.run_id, 'test-run-token'),
    incarnation: 'inc_test',
    bufferLimit: 100,
  })
  const run = runAgent({ spec, reporter, backend: async () => backend })

  const deadline = performance.now() + 10_000
  while (!backend.calls.includes('interrupt') && performance.now() < deadline) await sleep(10)
  expect(backend.calls).toContain('interrupt')
  expect(backend.yieldedAtInterrupt).toBe(100)
  expect(reporter.pending).toBe(100)
  // While the server stays down the runner reads nothing more and keeps every event.
  await sleep(500)
  expect(backend.yielded).toBe(100)
  expect(reporter.pending).toBe(100)

  await server.up()
  expect(await run).toBe(1)
  const expected = [
    ...Array.from({ length: 100 }, (_, i) => output(i + 1)),
    { type: 'failed', error_class: 'interrupted', retry_at: null },
  ]
  expect(server.events).toEqual(expected.map((event, i) => ({ local_seq: i + 1, event })))
}, 20_000)
