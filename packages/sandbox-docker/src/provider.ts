// The Docker Sandbox Provider (design 3.5 and 6.4): hardened containers, one volume per bot, a closed network.
import type { SandboxProvider, SandboxRef, SandboxSpec, SandboxStatus, VolumeRef } from '@crew/contracts'
import { createDocker, hardeningFlags, isDockerError } from './docker.ts'
import { ensureSandboxNetwork, type SandboxNetworkOptions } from './network.ts'

export interface DockerProviderOptions {
  crewId: string
  /** Default `docker`. */
  dockerBin?: string
  /** A docker command slower than this is an `unknown` answer; default 15 000 ms. */
  commandTimeoutMs?: number
  network: SandboxNetworkOptions
  /** The vendor login directory on the host and its path in the sandbox (docs/trials/backend-claude-code.md). */
  loginDir: { hostPath: string; mountAs: string }
  /** Passed to `--memory`, `--cpus` and `--pids-limit`. */
  limits: { memory: string; cpus: string; pids: number }
}

export type DockerSandboxProvider = SandboxProvider & { ensureNetwork(): Promise<void> }

const defaultCommandTimeoutMs = 15_000
const stopGraceSeconds = 5
// Crew, bot and run ids become parts of Docker object names and labels.
const idPattern = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/

function checkId(kind: string, id: string): void {
  if (!idPattern.test(id)) throw new Error(`Invalid ${kind} for a Docker name: ${id}`)
}

// `--mount` takes comma-separated fields, and a runtime socket must never reach a sandbox.
function checkMountPath(path: string): void {
  if (!path.startsWith('/') || /[,"\n]/.test(path) || /(docker|podman)\.sock/.test(path)) {
    throw new Error(`Invalid sandbox mount path: ${path}`)
  }
}

export function volumeName(crewId: string, botId: string): string {
  return `crew-${crewId}-bot-${botId}`
}

export function createDockerSandboxProvider(opts: DockerProviderOptions): DockerSandboxProvider {
  checkId('crew id', opts.crewId)
  checkMountPath(opts.loginDir.hostPath)
  checkMountPath(opts.loginDir.mountAs)
  const timeoutMs = opts.commandTimeoutMs ?? defaultCommandTimeoutMs
  const docker = createDocker(opts.dockerBin ?? 'docker', timeoutMs)

  return {
    ensureNetwork: () => ensureSandboxNetwork(docker, opts.crewId, opts.network),

    async ensureVolume(botId) {
      checkId('bot id', botId)
      const name = volumeName(opts.crewId, botId)
      // `docker volume create` returns the existing volume when the name is taken.
      await docker([
        'volume',
        'create',
        '--label',
        `crew.crew_id=${opts.crewId}`,
        '--label',
        `crew.bot_id=${botId}`,
        name,
      ])
      return { crew_id: opts.crewId, bot_id: botId, name } satisfies VolumeRef
    },

    async start(spec) {
      const args = runArgs(opts, spec)
      try {
        const id = (await docker(args)).split('\n').at(-1) ?? ''
        if (!/^[0-9a-f]{12,64}$/.test(id)) throw new Error('docker run did not return a container id')
        return { id, crew_id: spec.crew_id, bot_id: spec.bot_id, run_id: spec.run_id } satisfies SandboxRef
      } catch (error) {
        // `docker run` can leave a created container behind when the start itself fails.
        await docker(['rm', '--force', containerName(spec)]).catch(() => {})
        throw error
      }
    },

    async status(ref) {
      let state: string
      try {
        state = await docker(['container', 'inspect', '--format', '{{.State.Status}}', ref.id])
      } catch (error) {
        return isDockerError(error, 'no_such_object') ? 'missing' : 'unknown'
      }
      return stateToStatus[state] ?? 'unknown'
    },

    async stop(ref) {
      try {
        await docker(['stop', '--time', String(stopGraceSeconds), ref.id], {
          timeoutMs: timeoutMs + stopGraceSeconds * 1000,
        })
        await docker(['rm', '--force', ref.id])
      } catch (error) {
        if (!isDockerError(error, 'no_such_object')) throw error
      }
    },

    async list(crewId) {
      checkId('crew id', crewId)
      const output = await docker([
        'ps',
        '--all',
        '--no-trunc',
        '--filter',
        `label=crew.crew_id=${crewId}`,
        '--filter',
        'label=crew.run_id',
        '--format',
        '{{.ID}}\t{{.Label "crew.crew_id"}}\t{{.Label "crew.bot_id"}}\t{{.Label "crew.run_id"}}',
      ])
      return output
        .split('\n')
        .filter((line) => line.trim() !== '')
        .map((line) => {
          const [id = '', crew_id = '', bot_id = '', run_id = ''] = line.split('\t')
          return { id, crew_id, bot_id, run_id } satisfies SandboxRef
        })
    },
  }
}

// `paused`, `restarting`, `created` and `removing` are not answers the Supervisor can act on, so they stay `unknown`.
const stateToStatus: Record<string, SandboxStatus> = { running: 'running', exited: 'exited', dead: 'exited' }

function containerName(spec: SandboxSpec): string {
  return `crew-${spec.crew_id}-run-${spec.run_id}`
}

/**
 * The `docker run` arguments: no environment variable and no secret, only paths and labels.
 * The image's own command runs, unless the spec names one for a test or a diagnostic.
 */
function runArgs(opts: DockerProviderOptions, spec: SandboxSpec): string[] {
  if (spec.crew_id !== opts.crewId) throw new Error(`Sandbox spec for crew ${spec.crew_id} sent to crew ${opts.crewId}`)
  checkId('bot id', spec.bot_id)
  checkId('run id', spec.run_id)
  if (spec.volume.crew_id !== spec.crew_id || spec.volume.bot_id !== spec.bot_id) {
    throw new Error('Sandbox spec volume belongs to another bot')
  }
  checkId('volume name', spec.volume.name)
  checkMountPath(spec.run_files_dir)
  const network =
    spec.network === 'gateways' ? ['--network', opts.network.name, '--dns', '127.0.0.1'] : ['--network', 'none']
  const login = spec.mount_login
    ? ['--mount', `type=bind,source=${opts.loginDir.hostPath},target=${opts.loginDir.mountAs}`]
    : []
  return [
    'run',
    '--detach',
    '--name',
    containerName(spec),
    '--label',
    `crew.crew_id=${spec.crew_id}`,
    '--label',
    `crew.bot_id=${spec.bot_id}`,
    '--label',
    `crew.run_id=${spec.run_id}`,
    ...hardeningFlags,
    '--memory',
    opts.limits.memory,
    '--cpus',
    opts.limits.cpus,
    '--pids-limit',
    String(opts.limits.pids),
    ...network,
    '--mount',
    `type=volume,source=${spec.volume.name},target=/bot`,
    ...login,
    '--mount',
    `type=bind,source=${spec.run_files_dir},target=/run/crew,readonly`,
    spec.image,
    ...(spec.command ?? []),
  ]
}
