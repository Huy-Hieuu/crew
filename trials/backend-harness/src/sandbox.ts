import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'

const exec = promisify(execFile)
export async function docker(args: string[]): Promise<string> {
  // Never surface Docker stderr: run arguments may contain environment credentials.
  try {
    return (await exec('docker', args, { maxBuffer: 4 * 1024 * 1024 })).stdout.trim()
  } catch {
    throw new Error(`Docker ${args[0]} failed`)
  }
}
export interface TrialSandboxSpec {
  image: string
  cmd: string[]
  env: Record<string, string>
  mounts: { source: string; target: string; readOnly: boolean }[]
  runId: string
}
export interface TrialSandbox {
  id: string
  logs(): AsyncIterable<string>
  kill(): Promise<void>
  wait(): Promise<number>
}

export const hardening = [
  '--cap-drop',
  'ALL',
  '--security-opt',
  'no-new-privileges',
  '--user',
  '10001:10001',
  '--read-only',
  '--tmpfs',
  '/tmp:rw,nosuid,nodev,size=64m,mode=1777',
  '--pids-limit',
  '128',
  '--memory',
  '1g',
  '--cpus',
  '1',
] as const

export async function runSandbox(spec: TrialSandboxSpec, network: string): Promise<TrialSandbox> {
  const name = `crew-trial-run-${randomUUID()}`
  const env = Object.entries(spec.env).flatMap(([key, value]) => {
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key) || value.includes('\0')) throw new Error('Invalid sandbox environment')
    return ['--env', `${key}=${value}`]
  })
  const mounts = spec.mounts.flatMap((mount) => {
    // Reject runtime sockets even if a caller accidentally supplies one.
    if (
      mount.source.includes(',') ||
      mount.target.includes(',') ||
      /(?:docker|podman)\.sock/.test(`${mount.source}:${mount.target}`) ||
      !mount.target.startsWith('/')
    )
      throw new Error('Invalid sandbox mount')
    return [
      '--mount',
      `type=${mount.source.startsWith('/') ? 'bind' : 'volume'},source=${mount.source},target=${mount.target}${mount.readOnly ? ',readonly' : ''}`,
    ]
  })
  for (const mount of spec.mounts) {
    if (!mount.source.startsWith('/')) await docker(['volume', 'inspect', mount.source])
  }
  try {
    const id = await docker([
      'run',
      '--detach',
      '--name',
      name,
      ...hardening,
      '--network',
      network,
      '--dns',
      '127.0.0.1',
      ...env,
      ...mounts,
      spec.image,
      ...spec.cmd,
    ])
    let removed = false
    let completion: Promise<number> | undefined
    const wait = () => {
      completion ??= docker(['wait', id]).then(Number)
      return completion
    }
    return {
      id,
      async *logs() {
        // Logs are transient output only. Never persist vendor CLI output here.
        const process = spawn('docker', ['logs', '--follow', id], { stdio: ['ignore', 'pipe', 'ignore'] })
        const exited = new Promise<number | null>((resolve, reject) => {
          process.once('exit', resolve)
          process.once('error', reject)
        })
        try {
          for await (const chunk of process.stdout) yield String(chunk)
          if ((await exited) !== 0) throw new Error('Docker logs failed')
        } finally {
          process.kill()
        }
      },
      async kill() {
        if (removed) return
        await docker(['stop', '--signal', 'KILL', '--timeout', '0', id])
        await wait()
        await docker(['rm', '--force', '--volumes', id])
        removed = true
      },
      wait,
    }
  } catch (error) {
    await docker(['rm', '--force', '--volumes', name]).catch(() => {})
    throw error
  }
}

export async function inspectSandbox(id: string) {
  const data = JSON.parse(await docker(['inspect', id])) as {
    State: { Status: string; ExitCode: number }
    HostConfig: Record<string, unknown>
    NetworkSettings: { Networks: Record<string, unknown> }
  }[]
  const result = data[0]
  if (!result) throw new Error('Missing sandbox')
  // Return only hardening facts, never Config.Env or host mount locations.
  const hostConfig = Object.fromEntries(
    ['ReadonlyRootfs', 'CapDrop', 'SecurityOpt', 'PidsLimit', 'Memory', 'NanoCpus'].map((key) => [
      key,
      result.HostConfig[key],
    ]),
  )
  return {
    status: result.State.Status,
    exitCode: result.State.ExitCode,
    hostConfig,
    networks: Object.keys(result.NetworkSettings.Networks),
  }
}
