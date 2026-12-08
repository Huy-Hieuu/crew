import { expect, it } from 'vitest'
import { runTrial } from './trial.ts'

it('passes the two-process A2A 1.0 protocol trial', async () => {
  const result = await runTrial()
  expect(result.checks.filter((check) => !check.passed)).toEqual([])
  expect(result.checks).toHaveLength(7)
  expect(result.measurements?.peer_delays_ms).toHaveLength(20)
}, 45_000)
