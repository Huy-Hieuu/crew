// Finds the Execution Backend named in RunSpec.backend through the `crew.runtimes` manifest entries of the installed
// packages (design 4.5), so the Agent Runner imports no backend package by name.
import { readdir, readFile, realpath } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { ExecutionBackend } from '@crew/contracts'

/** One `crew.runtimes[]` entry of a runtime package's package.json. */
export interface RuntimeEntry {
  id: string
  /** The module that exports the factory, relative to the package directory. */
  module: string
  /** The name of the factory export. */
  export: string
}

/** What the Agent Runner gives every runtime factory: the sandbox paths, the gateway addresses and the run tokens. */
export interface RuntimeOptions {
  /** The vendor login mount, CLAUDE_CONFIG_DIR for Claude Code. */
  configDir: string
  modelGatewayUrl: string
  toolGatewayUrl: string
  /** The run token with audience `sandbox`. */
  runToken: string
  /** The run token with audience `model`. */
  modelToken: string
  /** Non-secret settings for tests, from /run/crew/backend-env.json. */
  extraEnv?: Record<string, string>
}

export type RuntimeFactory = (opts: RuntimeOptions) => ExecutionBackend

export interface FoundRuntime {
  /** The real path of the package directory. */
  packageDir: string
  entry: RuntimeEntry
}

interface Manifest {
  crew?: { runtimes?: unknown }
}

function isEntry(value: unknown): value is RuntimeEntry {
  if (typeof value !== 'object' || value === null) return false
  const entry = value as Record<string, unknown>
  return typeof entry.id === 'string' && typeof entry.module === 'string' && typeof entry.export === 'string'
}

async function packageDirs(nodeModules: string): Promise<string[]> {
  let names: string[]
  try {
    names = await readdir(nodeModules)
  } catch {
    return []
  }
  const dirs: string[] = []
  for (const name of names) {
    if (name.startsWith('.')) continue
    if (!name.startsWith('@')) {
      dirs.push(join(nodeModules, name))
      continue
    }
    const scoped = await readdir(join(nodeModules, name)).catch((): string[] => [])
    for (const child of scoped) dirs.push(join(nodeModules, name, child))
  }
  return dirs
}

async function runtimeIn(dir: string, id: string): Promise<FoundRuntime | null> {
  let manifest: Manifest
  try {
    manifest = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')) as Manifest
  } catch {
    // Not a package, or a link whose workspace was not installed.
    return null
  }
  const runtimes = manifest.crew?.runtimes
  if (!Array.isArray(runtimes)) return null
  const entry = runtimes.find((candidate): candidate is RuntimeEntry => isEntry(candidate) && candidate.id === id)
  return entry ? { packageDir: await realpath(dir), entry } : null
}

/** Searches each `node_modules` from `from` up to the root, nearest first, as Node resolves packages. */
export async function findRuntime(id: string, from: string): Promise<FoundRuntime> {
  for (let dir = resolve(from); ; dir = dirname(dir)) {
    for (const pkg of await packageDirs(join(dir, 'node_modules'))) {
      const found = await runtimeIn(pkg, id)
      if (found) return found
    }
    if (dirname(dir) === dir) break
  }
  throw new Error(`No installed runtime package declares the backend ${id}`)
}

/** Finds the runtime, imports its module and calls its factory. */
export async function loadBackend(
  id: string,
  opts: RuntimeOptions,
  from: string = import.meta.dirname,
): Promise<ExecutionBackend> {
  const { packageDir, entry } = await findRuntime(id, from)
  const mod = (await import(pathToFileURL(join(packageDir, entry.module)).href)) as Record<string, unknown>
  const factory = mod[entry.export]
  if (typeof factory !== 'function') throw new Error(`The runtime ${id} does not export ${entry.export}`)
  return (factory as RuntimeFactory)(opts)
}
