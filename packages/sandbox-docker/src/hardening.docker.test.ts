import { rmSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { SandboxRef } from '@crew/contracts'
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

const skip = skipWithoutDocker('hardening.docker.test.ts')

// Prints one JSON object of facts seen from inside the sandbox.
const probe = `
const fs = require('node:fs')
const { execFileSync } = require('node:child_process')
let rootWritable = false
try { fs.writeFileSync('/crew-must-not-write', 'x'); rootWritable = true } catch {}
let runFilesWritable = false
try { fs.writeFileSync('/run/crew/run-token', 'x'); runFilesWritable = true } catch {}
let tmpWritable = false
try { fs.writeFileSync('/tmp/scratch', 'x'); tmpWritable = true } catch {}
process.stdout.write(JSON.stringify({
  uid: execFileSync('id', ['-u'], { encoding: 'utf8' }).trim(),
  capEff: /^CapEff:\\s+(\\S+)$/m.exec(fs.readFileSync('/proc/self/status', 'utf8'))?.[1],
  noNewPrivs: /^NoNewPrivs:\\s+(\\S+)$/m.exec(fs.readFileSync('/proc/self/status', 'utf8'))?.[1],
  rootWritable,
  runFilesWritable,
  runSpec: fs.readFileSync('/run/crew/run-spec.json', 'utf8'),
  tmpWritable,
  dockerSocket: fs.existsSync('/var/run/docker.sock') || fs.existsSync('/run/docker.sock'),
  loginMounted: fs.readFileSync('/proc/self/mountinfo', 'utf8').split('\\n').some((l) => l.split(' ')[4] === '/login'),
  env: Object.keys(process.env).filter((k) => /TOKEN|KEY|SECRET/i.test(k)),
}))
`

describe.skipIf(skip)('sandbox hardening', () => {
  const crewId = newCrewId()
  const provider = createDockerSandboxProvider(providerOptions(crewId))
  const runFilesDir = makeRunFilesDir()
  let sandbox: SandboxRef

  beforeAll(async () => {
    await buildTestImage()
    const volume = await provider.ensureVolume('bot1')
    sandbox = await provider.start({
      crew_id: crewId,
      bot_id: 'bot1',
      run_id: 'run1',
      image: testImage,
      volume,
      run_files_dir: runFilesDir,
      network: 'none',
      mount_login: true,
    })
  }, 300_000)
  afterAll(async () => {
    await removeCrew(crewId)
    rmSync(runFilesDir, { recursive: true, force: true })
  }, 120_000)

  it('runs as a non-root user with no capabilities, a read-only root and no Docker socket', async () => {
    const facts = JSON.parse(await nodeIn(sandbox.id, probe))
    expect(facts.uid).not.toBe('0')
    expect(facts.uid).toBe('10001')
    expect(facts.capEff).toMatch(/^0+$/)
    expect(facts.noNewPrivs).toBe('1')
    expect(facts.rootWritable).toBe(false)
    expect(facts.dockerSocket).toBe(false)
    expect(facts.runFilesWritable).toBe(false)
    expect(facts.runSpec).toBe('{}')
    expect(facts.tmpWritable).toBe(true)
    expect(facts.loginMounted).toBe(true)
    expect(facts.env).toEqual([])
  }, 60_000)

  it('has the configured limits and no network', async () => {
    const host = JSON.parse(await docker(['container', 'inspect', '--format', '{{json .HostConfig}}', sandbox.id]))
    expect(host).toMatchObject({
      ReadonlyRootfs: true,
      CapDrop: ['ALL'],
      SecurityOpt: ['no-new-privileges'],
      Memory: 512 * 1024 ** 2,
      NanoCpus: 1_000_000_000,
      PidsLimit: 128,
      NetworkMode: 'none',
      Privileged: false,
    })
    expect(host.CapAdd ?? []).toEqual([])
  }, 60_000)
})
