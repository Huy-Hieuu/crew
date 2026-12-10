// Configuration of the Crew server, read from the environment with defaults.
//
// | Variable                        | Default                     | Meaning                                                    |
// | ------------------------------- | --------------------------- | ---------------------------------------------------------- |
// | CREW_HOME                       | ~/.crew                     | Crews, run files, the server secret, the login directory   |
// | CREW_API_PORT                   | 4400                        | Owner listener, bound to 127.0.0.1 only                    |
// | CREW_SANDBOX_PORT               | 4401                        | Sandbox listener: /mcp and POST /runs/{run}/events         |
// | CREW_MODEL_PORT                 | 4402                        | Model Gateway listener                                     |
// | CREW_ANTHROPIC_UPSTREAM         | https://api.anthropic.com   | Tests point it at the stand-in model                       |
// | CREW_IMAGE                      | crew/agent-runner:dev       | The sandbox image                                          |
// | CREW_BOT_MODEL                  | claude-sonnet-4-6           | The default bot's model (docs/trials/backend-claude-code.md) |
// | CREW_SANDBOX_BIND               | see below                   | Address of the two sandbox-facing listeners                |
// | CREW_BACKEND_ENV                | unset                       | Test only: non-secret backend environment, a JSON object   |
// | CREW_FETCH_ALLOW_PRIVATE_HOSTS  | unset                       | Test only: comma-separated hosts web.fetch may reach       |
//
// CREW_SANDBOX_BIND: the relay of the sandbox network (docs/trials/backend-harness.md) reaches the host through
// host.docker.internal, mapped to host-gateway. On Linux that is the default bridge's gateway address, so the listeners
// bind there and never on 0.0.0.0, which would put them on every interface. On Docker Desktop (macOS) the VM forwards
// host.docker.internal to the host's loopback, so the listeners stay on 127.0.0.1. A port of 0 picks a free port.
//
// CREW_BACKEND_ENV, for example {"ANTHROPIC_API_KEY":"placeholder"}, is written as backend-env.json for every run so
// the CLI talks to the stand-in model without a login. It must never hold a real secret. With it set, `npm start`
// does not require a signed-in login directory, but still creates the directory and its projects link.
import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

export interface ServerConfig {
  home: string
  apiPort: number
  sandboxPort: number
  modelPort: number
  anthropicUpstream: string
  image: string
  botModel: string
  /** Undefined means the platform default, resolved at start by resolveSandboxBind. */
  sandboxBind: string | undefined
  backendEnv: Record<string, string> | undefined
  fetchAllowPrivateHosts: string[]
}

/** The model of the Claude Code trial (docs/trials/backend-claude-code.md). */
export const DEFAULT_BOT_MODEL = 'claude-sonnet-4-6'
export const DEFAULT_IMAGE = 'crew/agent-runner:dev'

export class ConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ConfigError'
  }
}

type Env = Readonly<Record<string, string | undefined>>

function value(env: Env, name: string): string | undefined {
  const v = env[name]?.trim()
  return v === undefined || v === '' ? undefined : v
}

function port(env: Env, name: string, fallback: number): number {
  const v = value(env, name)
  if (v === undefined) return fallback
  if (!/^\d+$/.test(v) || Number(v) > 65535) throw new ConfigError(`${name} must be a port number from 0 to 65535`)
  return Number(v)
}

function backendEnv(env: Env): Record<string, string> | undefined {
  const v = value(env, 'CREW_BACKEND_ENV')
  if (v === undefined) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(v)
  } catch {
    throw new ConfigError('CREW_BACKEND_ENV must be a JSON object of strings')
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new ConfigError('CREW_BACKEND_ENV must be a JSON object of strings')
  }
  for (const field of Object.values(parsed)) {
    if (typeof field !== 'string') throw new ConfigError('CREW_BACKEND_ENV must be a JSON object of strings')
  }
  return parsed as Record<string, string>
}

export function loadConfig(env: Env = process.env): ServerConfig {
  const upstream = value(env, 'CREW_ANTHROPIC_UPSTREAM') ?? 'https://api.anthropic.com'
  if (!URL.canParse(upstream)) throw new ConfigError('CREW_ANTHROPIC_UPSTREAM must be a URL')
  return {
    home: resolve(value(env, 'CREW_HOME') ?? join(homedir(), '.crew')),
    apiPort: port(env, 'CREW_API_PORT', 4400),
    sandboxPort: port(env, 'CREW_SANDBOX_PORT', 4401),
    modelPort: port(env, 'CREW_MODEL_PORT', 4402),
    anthropicUpstream: upstream,
    image: value(env, 'CREW_IMAGE') ?? DEFAULT_IMAGE,
    botModel: value(env, 'CREW_BOT_MODEL') ?? DEFAULT_BOT_MODEL,
    sandboxBind: value(env, 'CREW_SANDBOX_BIND'),
    backendEnv: backendEnv(env),
    fetchAllowPrivateHosts: (value(env, 'CREW_FETCH_ALLOW_PRIVATE_HOSTS') ?? '')
      .split(',')
      .map((h) => h.trim())
      .filter((h) => h !== ''),
  }
}

/** The default bridge's gateway address, which host-gateway names on Linux. */
function bridgeGateway(): Promise<string> {
  const { promise, resolve, reject } = Promise.withResolvers<string>()
  execFile(
    'docker',
    ['network', 'inspect', 'bridge', '--format', '{{range .IPAM.Config}}{{.Gateway}} {{end}}'],
    { timeout: 15_000 },
    (error, stdout) => {
      const ipv4 = stdout.split(/\s+/).find((a) => /^\d+\.\d+\.\d+\.\d+$/.test(a))
      if (error || ipv4 === undefined) {
        reject(new ConfigError('Could not read the Docker bridge gateway address; set CREW_SANDBOX_BIND'))
      } else {
        resolve(ipv4)
      }
    },
  )
  return promise
}

/** CREW_SANDBOX_BIND, or the platform default described at the top of this file. */
export async function resolveSandboxBind(config: ServerConfig, platform = process.platform): Promise<string> {
  if (config.sandboxBind !== undefined) return config.sandboxBind
  return platform === 'linux' ? bridgeGateway() : '127.0.0.1'
}
