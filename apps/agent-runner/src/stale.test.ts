import { expect, test } from 'vitest'
import { httpTransport, Reporter } from './reporter.ts'
import { runAgent } from './run.ts'
import { FakeBackend, output, ReportServer, spec, started } from './test-support/fakes.ts'

test.each([
  [409, 'stale'],
  [410, 'ended'],
])('a %i answer stops the backend and the runner exits with code 3', async (status, failure) => {
  const server = new ReportServer()
  server.status = (report) => (report.events.length > 0 ? status : 200)
  await server.up()
  try {
    const backend = new FakeBackend()
    const reporter = new Reporter({
      transport: httpTransport(server.url, spec.run_id, 'test-run-token'),
      incarnation: 'inc_test',
    })
    const run = runAgent({ spec, reporter, backend: async () => backend })
    backend.emit(started, output(1))
    expect(await run).toBe(3)
    expect(reporter.failure).toBe(failure)
    expect(backend.calls).toEqual(['start', 'stop'])
  } finally {
    await server.down()
  }
})
