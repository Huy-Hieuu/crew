import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { ExecutionBackend } from '@crew/contracts'
import { expect, test } from 'vitest'

interface RuntimeEntry {
  id: string
  module: string
  export: string
  capabilities: unknown
}

const packageDir = join(import.meta.dirname, '..')
const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')) as {
  crew?: { runtimes?: RuntimeEntry[] }
}

test('the manifest declares one runtime claude-code whose entry exports createClaudeCodeBackend', async () => {
  const runtimes = manifest.crew?.runtimes ?? []
  expect(runtimes).toHaveLength(1)
  const [runtime] = runtimes
  expect(runtime).toMatchObject({ id: 'claude-code', export: 'createClaudeCodeBackend' })

  // Loaded from the path the manifest names, the way the Runtime loads a runtime package, so a static import cannot work.
  const entry = (await import(pathToFileURL(join(packageDir, runtime!.module)).href)) as Record<string, unknown>
  const factory = entry[runtime!.export]
  expect(typeof factory).toBe('function')

  const backend = (factory as (opts: object) => ExecutionBackend)({
    configDir: '/login',
    modelGatewayUrl: 'http://model-gateway:4402',
    toolGatewayUrl: 'http://sandbox-gateway:4401',
    runToken: 'unused',
  })
  expect(runtime!.capabilities).toEqual(backend.describe())
  expect(backend.describe()).toEqual({
    resume: true,
    interrupt: false,
    approvals: 'gateway',
    usage: 'events',
    messages: false,
  })
})
