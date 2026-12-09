// A child process for signal.test.ts: the Agent Runner's run loop with a fake backend, stopped by a real SIGTERM.
// Its settings come from the environment: CHILD_SERVER_URL and CHILD_GRACE_MS.
import { httpTransport, Reporter } from '../reporter.ts'
import { abortOnTermination, runAgent } from '../run.ts'
import { FakeBackend, output, spec, started } from './fakes.ts'

const backend = new FakeBackend()
const stop = backend.stop.bind(backend)
backend.stop = async () => {
  process.stdout.write('stop\n')
  await stop()
}

const reporter = new Reporter({
  transport: httpTransport(process.env.CHILD_SERVER_URL!, spec.run_id, 'test-run-token'),
  incarnation: 'inc_test',
  // Outputs wait in the buffer, so only the flush on SIGTERM can deliver them.
  batchDelayMs: 600_000,
})
const signal = abortOnTermination()
const run = runAgent({
  spec,
  reporter,
  signal,
  backend: async () => backend,
  graceMs: Number(process.env.CHILD_GRACE_MS),
})
backend.emit(started, output(1), output(2), output(3))
process.stdout.write('ready\n')
process.exit(await run)
