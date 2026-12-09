// Shared setup for the *.docker.test.ts files of the Docker Sandbox Provider.
import { randomUUID } from 'node:crypto'
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDocker } from './docker.ts'
import type { DockerProviderOptions } from './provider.ts'

export const docker = createDocker('docker', 120_000)

const dockerAnswers = await docker(['info', '--format', '{{.ServerVersion}}'], { timeoutMs: 15_000 }).then(
  () => true,
  () => false,
)

/** True when the test must skip: Docker does not answer and this is not CI, where Docker must exist. */
export function skipWithoutDocker(name: string): boolean {
  const skip = !dockerAnswers && !process.env.CI
  if (skip) console.log(`SKIP ${name}: Docker does not answer`)
  return skip
}

/**
 * A stand-in sandbox image: the pinned Node image the relay also uses, kept running until stopped.
 * Like the Agent Runner image, it gives /bot and /login to the sandbox user, so a new volume is writable.
 */
export const testImage = 'crew-sandbox-docker-test:1'
const testDockerfile = `FROM node:26.14.0-bookworm-slim
RUN mkdir -p /bot /login && chown 10001:10001 /bot /login
CMD ["node", "-e", "process.on('SIGTERM', () => process.exit(0)); setInterval(() => {}, 1 << 30)"]
`

export async function buildTestImage(): Promise<void> {
  await docker(['build', '--tag', testImage, '-'], { input: testDockerfile, timeoutMs: 300_000 })
}

/** A crew id unique to one test file run, so parallel files and earlier runs never meet. */
export function newCrewId(): string {
  return `t${randomUUID().replaceAll('-', '').slice(0, 12)}`
}

/** A run files directory readable by the sandbox user, holding stand-in run files. */
export function makeRunFilesDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'crew-run-files-'))
  chmodSync(dir, 0o755)
  for (const [name, content] of [
    ['run-spec.json', '{}'],
    ['run-token', 'stand-in-run-token'],
    ['model-token', 'stand-in-model-token'],
  ] as const) {
    writeFileSync(join(dir, name), content, { mode: 0o644 })
  }
  return dir
}

export function providerOptions(crewId: string, overrides: Partial<DockerProviderOptions> = {}): DockerProviderOptions {
  const loginDir = mkdtempSync(join(tmpdir(), 'crew-login-'))
  chmodSync(loginDir, 0o777)
  return {
    crewId,
    commandTimeoutMs: 60_000,
    network: { name: `crew-${crewId}-sandbox`, relayName: `crew-${crewId}-relay`, forwards: [] },
    loginDir: { hostPath: loginDir, mountAs: '/login' },
    limits: { memory: '512m', cpus: '1', pids: 128 },
    ...overrides,
  }
}

/** Runs a Node script inside a running sandbox as the sandbox user and returns its standard output. */
export async function nodeIn(containerId: string, script: string, ...args: string[]): Promise<string> {
  return docker(['exec', containerId, 'node', '-e', script, ...args])
}

/** Removes every container, volume and network a test crew left behind. */
export async function removeCrew(crewId: string, networkName?: string): Promise<void> {
  const label = `label=crew.crew_id=${crewId}`
  const containers = await docker(['ps', '--all', '--quiet', '--filter', label])
  if (containers) await docker(['rm', '--force', ...containers.split('\n')])
  if (networkName) await docker(['network', 'rm', networkName]).catch(() => {})
  const volumes = await docker(['volume', 'ls', '--quiet', '--filter', label])
  if (volumes) await docker(['volume', 'rm', '--force', ...volumes.split('\n')])
}
