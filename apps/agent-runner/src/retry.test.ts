import { setTimeout as sleep } from 'node:timers/promises'
import { expect, test } from 'vitest'
import { httpTransport, Reporter } from './reporter.ts'
import { runAgent } from './run.ts'
import { completed, FakeBackend, output, ReportServer, spec, started } from './test-support/fakes.ts'

test('the server refuses connections for 3 seconds, then accepts: every event arrives once, in order', async () => {
  const server = new ReportServer()
  await server.up()
  await server.down()
  const downAt = performance.now()
  const backend = new FakeBackend()
  const reporter = new Reporter({
    transport: httpTransport(server.url, spec.run_id, 'test-run-token'),
    incarnation: 'inc_test',
  })
  const run = runAgent({ spec, reporter, backend: async () => backend })

  backend.emit(started, ...Array.from({ length: 30 }, (_, i) => output(i + 1)))
  await sleep(1500)
  backend.emit(...Array.from({ length: 30 }, (_, i) => output(i + 31)), completed)
  await sleep(3000 - (performance.now() - downAt))
  await server.up()
  backend.end()

  expect(await run).toBe(0)
  const pushed = [started, ...Array.from({ length: 60 }, (_, i) => output(i + 1)), completed]
  expect(server.events).toEqual(pushed.map((event, i) => ({ local_seq: i + 1, event })))
  // Retries reuse the same numbers and never reorder: every report holds consecutive numbers that continue the
  // accepted prefix or repeat part of it.
  let accepted = 0
  for (const { report } of server.received) {
    const seqs = report.events.map((e) => e.local_seq)
    seqs.forEach((seq, i) => expect(seq).toBe(seqs[0]! + i))
    if (seqs.length > 0) expect(seqs[0]).toBeLessThanOrEqual(accepted + 1)
    accepted = Math.max(accepted, ...seqs)
  }
  expect(accepted).toBe(pushed.length)
}, 20_000)
