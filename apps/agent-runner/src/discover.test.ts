import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, expect, test } from 'vitest'
import { findRuntime, loadBackend, type RuntimeOptions } from './discover.ts'

const options: RuntimeOptions = {
  configDir: '/login',
  modelGatewayUrl: 'http://model-gateway:4402',
  toolGatewayUrl: 'http://sandbox-gateway:4401',
  runToken: 'test-run-token',
  modelToken: 'test-model-token',
}

const dirs: string[] = []
afterAll(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true })
})

test('finds the installed Claude Code runtime through its crew.runtimes entry', async () => {
  const found = await findRuntime('claude-code', import.meta.dirname)
  expect(found.packageDir).toBe(resolve(import.meta.dirname, '../../../packages/backend-claude-code'))
  expect(found.entry).toMatchObject({ id: 'claude-code', export: 'createClaudeCodeBackend' })
  const backend = await loadBackend('claude-code', options)
  expect(backend.describe()).toMatchObject({ resume: true })
})

test('loads a runtime from the nearest node_modules and passes the options to its factory', async () => {
  const root = await mkdtemp(join(tmpdir(), 'crew-agent-runner-discover-'))
  dirs.push(root)
  const pkg = join(root, 'node_modules', '@other', 'runtime-fake')
  await mkdir(join(pkg, 'lib'), { recursive: true })
  await mkdir(join(root, 'node_modules', '.bin'), { recursive: true })
  await mkdir(join(root, 'app', 'src'), { recursive: true })
  await writeFile(
    join(pkg, 'package.json'),
    JSON.stringify({
      name: '@other/runtime-fake',
      crew: { runtimes: [{ id: 'fake', module: './lib/index.js', export: 'make' }] },
    }),
  )
  await writeFile(join(pkg, 'lib', 'index.js'), 'export const make = (opts) => ({ describe: () => ({ opts }) })\n')
  const backend = await loadBackend('fake', options, join(root, 'app', 'src'))
  expect(backend.describe()).toEqual({ opts: options })
  await expect(findRuntime('missing', join(root, 'app', 'src'))).rejects.toThrow('No installed runtime package')
})
