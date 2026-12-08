import { expect, it } from 'vitest'
import { docker } from './sandbox.ts'
import { selfTest } from './self-test.ts'

let available = true
try {
  await docker(['info', '--format', '{{.ServerVersion}}'])
} catch {
  available = false
}
if (!available && !process.env.CI) console.log('SKIP backend harness Docker self-test: Docker does not answer')
it.skipIf(!available && !process.env.CI)(
  'proves the sandbox network and hardening recipe',
  async () => {
    expect(await selfTest()).toBe(true)
  },
  120_000,
)
