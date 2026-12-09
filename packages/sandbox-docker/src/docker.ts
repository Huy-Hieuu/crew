// A thin wrapper over the docker CLI used by the Docker Sandbox Provider.
// Every command has a timeout, and failures are classified so callers can answer `unknown` honestly.
import { execFile } from 'node:child_process'

export type DockerErrorKind = 'timeout' | 'no_such_object' | 'failed'

export class DockerError extends Error {
  readonly kind: DockerErrorKind

  constructor(kind: DockerErrorKind, message: string) {
    super(message)
    this.name = 'DockerError'
    this.kind = kind
  }
}

export interface DockerRunOptions {
  /** Overrides the default command timeout for a slow command such as `docker build`. */
  timeoutMs?: number
  /** Written to the command's standard input. */
  input?: string
}

export type Docker = (args: string[], opts?: DockerRunOptions) => Promise<string>

const noSuchObject = /no such (container|object|volume|network|image)|network \S+ not found/i
const maxBuffer = 16 * 1024 * 1024

/**
 * Returns a function that runs one docker command and resolves with its trimmed standard output.
 * Arguments never carry a secret, so the first line of Docker's error output is safe to report.
 */
export function createDocker(bin: string, defaultTimeoutMs: number): Docker {
  return (args, opts = {}) => {
    const { promise, resolve, reject } = Promise.withResolvers<string>()
    const timeout = opts.timeoutMs ?? defaultTimeoutMs
    const child = execFile(
      bin,
      args,
      { timeout, killSignal: 'SIGKILL', maxBuffer, encoding: 'utf8' },
      (error, stdout, stderr) => {
        if (!error) return resolve(stdout.trim())
        const command = `docker ${args[0] ?? ''}`
        if (error.killed || error.signal) {
          return reject(new DockerError('timeout', `${command} did not answer within ${timeout} ms`))
        }
        const detail = (stderr || error.message).trim().split('\n')[0]?.slice(0, 500) ?? ''
        const kind = noSuchObject.test(stderr) ? 'no_such_object' : 'failed'
        reject(new DockerError(kind, `${command} failed: ${detail}`))
      },
    )
    child.stdin?.on('error', () => {})
    child.stdin?.end(opts.input ?? '')
    return promise
  }
}

export function isDockerError(error: unknown, kind: DockerErrorKind): boolean {
  return error instanceof DockerError && error.kind === kind
}

/** Container hardening shared by every sandbox and the relay (docs/trials/backend-harness.md). */
export const hardeningFlags = [
  '--cap-drop',
  'ALL',
  '--security-opt',
  'no-new-privileges',
  '--user',
  '10001:10001',
  '--read-only',
  '--tmpfs',
  '/tmp:rw,nosuid,nodev,size=64m,mode=1777',
] as const
