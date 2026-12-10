// Bootstrap, idempotent at every start: the home directory, the server secret, the login directory,
// the Crew `crew_local` and its one Agent Bot `bot_research`, each created through the Task Service with its event.
// The sandbox network is ensured by wire.ts once the listeners know their ports.
import { randomBytes } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import type { Bot, Crew } from '@crew/contracts'
import { volumeName } from '@crew/sandbox-docker'
import { openCrewStore } from '@crew/storage'
import type { CrewStore } from '@crew/storage'
import { createTaskService } from '@crew/task-service'
import type { TaskService } from '@crew/task-service'

export const CREW_ID = 'crew_local'
export const BOT_ID = 'bot_research'
/** The opaque reference of the one local owner of Phase 1; never a personal detail. */
export const OWNER_REF = 'owner_local'
export const CONCURRENCY_CAP = 2
const SECRET_BYTES = 32

/** Where the vendor CLI keeps its login, mounted at /login in every sandbox. */
export function loginDir(home: string): string {
  return join(home, 'login')
}

/**
 * True when the owner has signed in: Claude Code on Linux keeps its login in `.credentials.json` of its config
 * directory (CLAUDE_CONFIG_DIR=/login). Only the file's presence is checked; it is never opened.
 */
export function hasLogin(home: string): boolean {
  return existsSync(join(loginDir(home), '.credentials.json'))
}

/** The home directory, private to the owner. Everything below it, the login directory too, relies on that. */
export function ensureHome(home: string): void {
  mkdirSync(home, { recursive: true, mode: 0o700 })
  chmodSync(home, 0o700)
}

/**
 * Creates the login directory and its `projects -> /bot/projects` link.
 * The Sandbox Provider bind-mounts the directory at /login, which hides the image's own link, so the link must be here:
 * session transcripts then stay on the bot's volume. On the host the link dangles, as expected.
 * The directory is writable by the sandbox user (uid 10001), which is not the host owner on Linux;
 * the private home above it keeps other host users out.
 */
export function ensureLoginDir(home: string): string {
  ensureHome(home)
  const dir = loginDir(home)
  mkdirSync(dir, { recursive: true })
  chmodSync(dir, 0o777)
  const link = join(dir, 'projects')
  let stat
  try {
    stat = lstatSync(link)
  } catch {
    stat = undefined
  }
  if (stat === undefined) {
    symlinkSync('/bot/projects', link)
  } else if (!stat.isSymbolicLink() || readlinkSync(link) !== '/bot/projects') {
    throw new Error(`${link} must be a link to /bot/projects`)
  }
  return dir
}

/** The run token secret: 32 random bytes in <home>/server-secret, mode 0600, created once. */
export function ensureServerSecret(home: string): Uint8Array {
  const path = join(home, 'server-secret')
  try {
    writeFileSync(path, randomBytes(SECRET_BYTES), { mode: 0o600, flag: 'wx' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  chmodSync(path, 0o600)
  const secret = new Uint8Array(readFileSync(path))
  if (secret.byteLength !== SECRET_BYTES) throw new Error(`${path} must hold exactly ${SECRET_BYTES} bytes`)
  return secret
}

export interface BootstrapOptions {
  home: string
  botModel: string
  /** Tests give each run its own Crew id; the product always uses crew_local. */
  crewId?: string
}

export interface Bootstrapped {
  secret: Uint8Array
  store: CrewStore
  tasks: TaskService
  crew: Crew
  bot: Bot
}

export function bootstrap(opts: BootstrapOptions): Bootstrapped {
  const crewId = opts.crewId ?? CREW_ID
  ensureHome(opts.home)
  const secret = ensureServerSecret(opts.home)
  ensureLoginDir(opts.home)
  const store = openCrewStore({ home: opts.home, crewId })
  try {
    const tasks = createTaskService(store)
    const crew = tasks.ensureCrew({
      id: crewId,
      name: 'Local Crew',
      owner: OWNER_REF,
      concurrency_cap: CONCURRENCY_CAP,
    })
    const bot = tasks.ensureBot({
      id: BOT_ID,
      role: 'agent',
      name: 'Researcher',
      mission: 'Read the web pages a task names and write what it asks for as an artifact.',
      backend: 'claude-code',
      model: opts.botModel,
      permission_profile: { tools: ['web.fetch', 'artifact.write'] },
      volume_ref: volumeName(crewId, BOT_ID),
      created_by: OWNER_REF,
    })
    return { secret, store, tasks, crew, bot }
  } catch (error) {
    store.close()
    throw error
  }
}
