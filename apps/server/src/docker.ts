// The Docker steps of the one-command start: does Docker answer, and is the sandbox image there.
import { execFile, spawn } from 'node:child_process'
import { resolve } from 'node:path'

/** The repository root, the build context of the sandbox image. */
export const REPO_ROOT = resolve(import.meta.dirname, '../../..')
const DOCKERFILE = resolve(REPO_ROOT, 'apps/agent-runner/Dockerfile')
const BUILD_TIMEOUT_MS = 30 * 60 * 1000

function docker(args: string[], timeoutMs: number): Promise<boolean> {
  const { promise, resolve } = Promise.withResolvers<boolean>()
  execFile('docker', args, { timeout: timeoutMs }, (error) => resolve(error === null))
  return promise
}

export function dockerAnswers(): Promise<boolean> {
  return docker(['info', '--format', '{{.ServerVersion}}'], 15_000)
}

export function imageExists(image: string): Promise<boolean> {
  return docker(['image', 'inspect', '--format', '{{.Id}}', image], 15_000)
}

/** Builds the sandbox image from apps/agent-runner/Dockerfile; `output` is where the build log goes. */
export async function buildImage(image: string, output: 'inherit' | 'ignore'): Promise<void> {
  const child = spawn('docker', ['build', '--tag', image, '--file', DOCKERFILE, REPO_ROOT], {
    stdio: ['ignore', output, output],
    timeout: BUILD_TIMEOUT_MS,
  })
  const { promise, resolve, reject } = Promise.withResolvers<void>()
  child.once('error', reject)
  child.once('exit', (code) => (code === 0 ? resolve() : reject(new Error(`docker build of ${image} exited ${code}`))))
  await promise
}

/** Builds the image only when it is missing. */
export async function ensureImage(image: string, output: 'inherit' | 'ignore'): Promise<void> {
  if (await imageExists(image)) return
  await buildImage(image, output)
}
