import { expect, it } from 'vitest'
import { toolChecks } from './fixtures.ts'

it('holds send and permission until allow/deny release and can turn holding off', async () => {
  expect((await toolChecks()).count).toBe(10)
})
