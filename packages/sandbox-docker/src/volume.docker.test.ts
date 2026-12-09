import { rmSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  buildTestImage,
  docker,
  makeRunFilesDir,
  newCrewId,
  nodeIn,
  providerOptions,
  removeCrew,
  skipWithoutDocker,
  testImage,
} from './docker-test-support.ts'
import { createDockerSandboxProvider } from './provider.ts'

const skip = skipWithoutDocker('volume.docker.test.ts')

describe.skipIf(skip)('bot volume', () => {
  const crewId = newCrewId()
  const provider = createDockerSandboxProvider(providerOptions(crewId))
  const runFilesDir = makeRunFilesDir()

  beforeAll(buildTestImage, 300_000)
  afterAll(async () => {
    await removeCrew(crewId)
    rmSync(runFilesDir, { recursive: true, force: true })
  }, 120_000)

  it('ensureVolume twice gives one labelled volume', async () => {
    const first = await provider.ensureVolume('bot1')
    const second = await provider.ensureVolume('bot1')
    expect(second).toEqual(first)
    expect(first.name).toBe(`crew-${crewId}-bot-bot1`)
    const listed = await docker(['volume', 'ls', '--quiet', '--filter', `label=crew.crew_id=${crewId}`])
    expect(listed.split('\n')).toEqual([first.name])
    const labels = JSON.parse(await docker(['volume', 'inspect', '--format', '{{json .Labels}}', first.name]))
    expect(labels).toMatchObject({ 'crew.crew_id': crewId, 'crew.bot_id': 'bot1' })
  }, 120_000)

  it('a file written by one sandbox on the volume is read by the next', async () => {
    const volume = await provider.ensureVolume('bot1')
    const spec = {
      crew_id: crewId,
      bot_id: 'bot1',
      image: testImage,
      volume,
      run_files_dir: runFilesDir,
      network: 'none' as const,
      mount_login: false,
    }
    const first = await provider.start({ ...spec, run_id: 'run1' })
    await nodeIn(first.id, "require('node:fs').writeFileSync('/bot/note.txt', 'kept between runs')")
    await provider.stop(first)
    expect(await provider.status(first)).toBe('missing')

    const second = await provider.start({ ...spec, run_id: 'run2' })
    expect(
      await nodeIn(second.id, "process.stdout.write(require('node:fs').readFileSync('/bot/note.txt', 'utf8'))"),
    ).toBe('kept between runs')
    await provider.stop(second)
  }, 180_000)
})
