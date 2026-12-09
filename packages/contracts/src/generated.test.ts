import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { generatedFile, generateTypes } from '../scripts/generate.ts'

it('the generated types are byte-identical to a fresh generation', async () => {
  const fresh = await generateTypes()
  expect(readFileSync(generatedFile, 'utf8') === fresh, 'run `npm run generate -w packages/contracts`').toBe(true)
}, 30_000)
