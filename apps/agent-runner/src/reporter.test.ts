import type { RunEventReport } from '@crew/contracts'
import { afterEach, describe, expect, test } from 'vitest'
import { httpTransport, Reporter, type ReporterOptions, type Transport } from './reporter.ts'
import { completed, FakeClock, output, ReportServer, settle, started } from './test-support/fakes.ts'

const reporters: Reporter[] = []
afterEach(() => {
  for (const reporter of reporters.splice(0)) reporter.close()
})

/** A reporter on a stepped clock whose transport accepts every report and records when it was sent. */
function stepped(opts: Partial<ReporterOptions> = {}) {
  const clock = new FakeClock()
  const sent: { at: number; report: RunEventReport }[] = []
  const transport: Transport = {
    async send(report) {
      sent.push({ at: clock.now(), report })
      return 200
    },
  }
  const reporter = new Reporter({ transport, clock, incarnation: 'inc_test', ...opts })
  reporters.push(reporter)
  const batches = () => sent.filter(({ report }) => report.events.length > 0)
  const shape = (list: typeof sent) => list.map(({ at, report }) => [at, report.events.map((e) => e.local_seq)])
  return { clock, sent, reporter, batches, shape }
}

describe('reporter', () => {
  test('events arrive at the server in order and complete, with the run token and incarnation', async () => {
    const server = new ReportServer()
    await server.up()
    try {
      const reporter = new Reporter({
        transport: httpTransport(`${server.url}/`, 'run_test', 'test-run-token'),
        incarnation: 'inc_test',
      })
      reporters.push(reporter)
      reporter.start()
      const pushed = [started, ...Array.from({ length: 120 }, (_, i) => output(i + 1)), completed]
      for (const [i, event] of pushed.entries()) {
        reporter.push(event)
        if (i % 25 === 0) await settle()
      }
      expect(await reporter.flush()).toBe(true)
      expect(server.events).toEqual(pushed.map((event, i) => ({ local_seq: i + 1, event })))
      // Each event was sent exactly once, and every request carried the bearer and the incarnation.
      expect(server.received.flatMap(({ report }) => report.events.map((e) => e.local_seq))).toEqual(
        pushed.map((_, i) => i + 1),
      )
      for (const { report, authorization } of server.received) {
        expect(authorization).toBe('Bearer test-run-token')
        expect(report.incarnation).toBe('inc_test')
      }
    } finally {
      await server.down()
    }
  })

  test('a batch is sent when it reaches 50 events', async () => {
    const { clock, reporter, batches, shape } = stepped()
    reporter.start()
    for (let i = 1; i <= 120; i++) reporter.push(output(i))
    await clock.advance(0)
    const seqs = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i)
    expect(shape(batches())).toEqual([
      [0, seqs(1, 50)],
      [0, seqs(51, 100)],
    ])
    await clock.advance(199)
    expect(batches()).toHaveLength(2)
    await clock.advance(1)
    expect(shape(batches())).toEqual([
      [0, seqs(1, 50)],
      [0, seqs(51, 100)],
      [200, seqs(101, 120)],
    ])
  })

  test('a batch is sent 200 ms after its first event', async () => {
    const { clock, reporter, batches, shape } = stepped()
    reporter.start()
    await clock.advance(1000)
    reporter.push(output(1))
    reporter.push(output(2))
    await clock.advance(150)
    reporter.push(output(3))
    await clock.advance(49)
    expect(batches()).toEqual([])
    await clock.advance(1)
    expect(shape(batches())).toEqual([[1200, [1, 2, 3]]])
    reporter.push(output(4))
    await clock.advance(200)
    expect(shape(batches())).toEqual([
      [1200, [1, 2, 3]],
      [1400, [4]],
    ])
  })

  test('started, completed and failed are sent at once with the events before them', async () => {
    const { clock, reporter, batches, shape } = stepped()
    reporter.start()
    await clock.advance(10)
    reporter.push(output(1))
    reporter.push(started)
    await clock.advance(0)
    expect(shape(batches())).toEqual([[10, [1, 2]]])
    await clock.advance(30)
    reporter.push(output(3))
    reporter.push({ type: 'failed', error_class: 'interrupted', retry_at: null })
    await clock.advance(0)
    await clock.advance(30)
    reporter.push(completed)
    await clock.advance(0)
    expect(shape(batches())).toEqual([
      [10, [1, 2]],
      [40, [3, 4]],
      [70, [5]],
    ])
  })

  test('heartbeats come on time while the run is quiet', async () => {
    const { clock, reporter, sent } = stepped()
    reporter.start()
    await clock.advance(12_000)
    reporter.push(output(1))
    await clock.advance(10_000)
    const heartbeats = sent.filter(({ report }) => report.events.length === 0).map(({ at }) => at)
    // One at start, then every 5 seconds without a send; the batch at 12.2 s moves the next one to 17.2 s.
    expect(heartbeats).toEqual([0, 5000, 10_000, 17_200])
    expect(sent.filter(({ report }) => report.events.length > 0).map(({ at }) => at)).toEqual([12_200])
  })

  test('the heartbeat interval is configurable', async () => {
    const { clock, reporter, sent } = stepped({ heartbeatMs: 1000 })
    reporter.start()
    await clock.advance(3500)
    expect(sent.map(({ at }) => at)).toEqual([0, 1000, 2000, 3000])
  })
})
