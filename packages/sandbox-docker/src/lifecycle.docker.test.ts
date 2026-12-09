import { rmSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  buildTestImage,
  makeRunFilesDir,
  newCrewId,
  providerOptions,
  removeCrew,
  skipWithoutDocker,
  testImage,
} from './docker-test-support.ts'
import { createDockerSandboxProvider, type DockerSandboxProvider } from './provider.ts'

const skip = skipWithoutDocker('lifecycle.docker.test.ts')

describe.skipIf(skip)('sandbox lifecycle', () => {
  const crewA = newCrewId()
  const crewB = newCrewId()
  const providerA = createDockerSandboxProvider(providerOptions(crewA))
  const providerB = createDockerSandboxProvider(providerOptions(crewB))
  const runFilesDir = makeRunFilesDir()

  async function start(provider: DockerSandboxProvider, crewId: string, botId: string, runId: string) {
    return provider.start({
      crew_id: crewId,
      bot_id: botId,
      run_id: runId,
      image: testImage,
      volume: await provider.ensureVolume(botId),
      run_files_dir: runFilesDir,
      network: 'none',
      mount_login: false,
    })
  }

  beforeAll(buildTestImage, 300_000)
  afterAll(async () => {
    await removeCrew(crewA)
    await removeCrew(crewB)
    rmSync(runFilesDir, { recursive: true, force: true })
  }, 120_000)

  it('start, status running, stop, status missing; stopping again is not an error', async () => {
    const sandbox = await start(providerA, crewA, 'bot1', 'run1')
    expect(sandbox).toMatchObject({ crew_id: crewA, bot_id: 'bot1', run_id: 'run1' })
    expect(await providerA.status(sandbox)).toBe('running')
    await providerA.stop(sandbox)
    expect(await providerA.status(sandbox)).toBe('missing')
    await expect(providerA.stop(sandbox)).resolves.toBeUndefined()
  }, 180_000)

  it("list returns only this Crew's sandboxes", async () => {
    const a1 = await start(providerA, crewA, 'bot1', 'run2')
    const a2 = await start(providerA, crewA, 'bot2', 'run3')
    const b1 = await start(providerB, crewB, 'bot1', 'run4')
    const byId = (x: { id: string }, y: { id: string }) => x.id.localeCompare(y.id)
    expect((await providerA.list(crewA)).sort(byId)).toEqual([a1, a2].sort(byId))
    expect(await providerB.list(crewB)).toEqual([b1])
    for (const [provider, ref] of [
      [providerA, a1],
      [providerA, a2],
      [providerB, b1],
    ] as const) {
      await provider.stop(ref)
    }
    expect(await providerA.list(crewA)).toEqual([])
  }, 180_000)
})
