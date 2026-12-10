// The Crew server's commands.
//   serve         `npm start`: checks Docker, the sandbox image and the login, then starts the server until SIGINT or SIGTERM.
//   login-claude  `npm run login:claude -w apps/server`: Claude Code's own sign-in, in the sandbox image, into <home>/login.
import { spawn } from 'node:child_process'
import { ensureLoginDir, hasLogin, loginDir } from './bootstrap.ts'
import { ConfigError, loadConfig, resolveSandboxBind } from './config.ts'
import type { ServerConfig } from './config.ts'
import { dockerAnswers, ensureImage } from './docker.ts'
import { stderrLogger } from './log.ts'
import { startCrewServer } from './wire.ts'

const SIGN_IN_COMMAND = 'npm run login:claude -w apps/server'

class ExitError extends Error {}

function say(line: string): void {
  process.stderr.write(`crew: ${line}\n`)
}

async function prepare(config: ServerConfig): Promise<void> {
  if (!(await dockerAnswers())) throw new ExitError('Docker does not answer. Start Docker, then run the command again.')
  say(`checking the sandbox image ${config.image}`)
  await ensureImage(config.image, 'inherit')
}

async function serve(): Promise<number> {
  const config = loadConfig()
  await prepare(config)
  // CREW_BACKEND_ENV (tests with the stand-in model) needs no login; the directory is still created by bootstrap.
  if (config.backendEnv === undefined && !hasLogin(config.home)) {
    throw new ExitError(
      `No Claude Code login in ${loginDir(config.home)}. Sign in once with:\n\n  ${SIGN_IN_COMMAND}\n`,
    )
  }
  const sandboxBind = await resolveSandboxBind(config)
  const server = await startCrewServer({ config, sandboxBind, logger: stderrLogger })
  say(`Crew API on ${server.urls.api}`)

  const { promise, resolve } = Promise.withResolvers<number>()
  let stopping = false
  const onSignal = (signal: NodeJS.Signals): void => {
    if (stopping) {
      say(`${signal} again, exiting now`)
      process.exit(1)
    }
    stopping = true
    say(`${signal}: stopping`)
    server.stop().then(
      () => resolve(0),
      (error: unknown) => {
        stderrLogger.error('stop_failed', { message: error instanceof Error ? error.message : String(error) })
        resolve(1)
      },
    )
  }
  process.on('SIGINT', onSignal)
  process.on('SIGTERM', onSignal)
  return promise
}

/**
 * The sign-in of docs/trials/backend-claude-code.md: the sandbox image, interactive, with the login directory mounted
 * at /login, running Claude Code's own `claude auth login`. The container has Docker's ordinary bridge network so the
 * vendor can authenticate it, and is removed when sign-in exits. Nothing here reads or prints the login.
 */
async function loginClaude(): Promise<number> {
  const config = loadConfig()
  await prepare(config)
  const dir = ensureLoginDir(config.home)
  const tty = process.stdin.isTTY ? ['--interactive', '--tty'] : ['--interactive']
  const child = spawn(
    'docker',
    [
      'run',
      '--rm',
      ...tty,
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
      '--mount',
      `type=bind,source=${dir},target=/login`,
      config.image,
      'claude',
      'auth',
      'login',
    ],
    { stdio: 'inherit' },
  )
  const { promise, resolve, reject } = Promise.withResolvers<number>()
  child.once('error', reject)
  child.once('exit', (code) => resolve(code ?? 1))
  const code = await promise
  if (code === 0 && hasLogin(config.home)) say('signed in; start the server with npm start')
  else say('sign-in did not finish')
  return code === 0 && hasLogin(config.home) ? 0 : 1
}

async function main(command: string | undefined): Promise<number> {
  try {
    if (command === 'serve') return await serve()
    if (command === 'login-claude') return await loginClaude()
    say('usage: node src/main.ts serve | login-claude')
    return 2
  } catch (error) {
    if (error instanceof ExitError || error instanceof ConfigError) {
      say(error.message)
      return 1
    }
    throw error
  }
}

// An explicit exit: idle keep-alive sockets to the model vendor must not hold the stopped server open.
process.exit(await main(process.argv[2]))
