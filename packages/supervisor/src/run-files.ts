// The files a sandbox reads at /run/crew: the run spec, a sandbox run token and a model run token.
// Layout: <home>/crews/<crew_id>/runs/<run_id>/{run-spec.json,run-token,model-token[,backend-env.json]}.
// The runs root is 0700, so no other host user can reach any run's files.
// The provider bind-mounts the per-run directory itself, so inside the sandbox only that directory and its files count:
// the directory is 0755 and the files 0644, readable by the sandbox user (uid 10001) that does not own them.
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { RunSpec } from '@crew/contracts'
import { issueRunToken } from '@crew/run-token'

export interface RunFilesInput {
  home: string
  spec: RunSpec
  tokenSecret: Uint8Array
  /** Expiry of both tokens, epoch milliseconds. */
  exp: number
  /** Non-secret backend settings, written as backend-env.json when present. */
  backendEnv?: Record<string, string>
}

export function runsRoot(home: string, crewId: string): string {
  return join(home, 'crews', crewId, 'runs')
}

export function runFilesDir(home: string, crewId: string, runId: string): string {
  return join(runsRoot(home, crewId), runId)
}

function writeFile(path: string, content: string): void {
  writeFileSync(path, content, { mode: 0o644 })
  // The mode given at creation is narrowed by the umask and ignored for an existing file.
  chmodSync(path, 0o644)
}

/** Writes (or rewrites, after a crash) every run file; returns the per-run directory. */
export function writeRunFiles(input: RunFilesInput): string {
  const { spec } = input
  const root = runsRoot(input.home, spec.crew_id)
  mkdirSync(root, { recursive: true, mode: 0o700 })
  chmodSync(root, 0o700)
  const dir = join(root, spec.run_id)
  mkdirSync(dir, { recursive: true, mode: 0o755 })
  chmodSync(dir, 0o755)
  const claims = { crew_id: spec.crew_id, run_id: spec.run_id, incarnation: spec.incarnation, exp: input.exp }
  writeFile(join(dir, 'run-spec.json'), `${JSON.stringify(spec, null, 2)}\n`)
  writeFile(join(dir, 'run-token'), issueRunToken(input.tokenSecret, { ...claims, aud: 'sandbox' }))
  writeFile(join(dir, 'model-token'), issueRunToken(input.tokenSecret, { ...claims, aud: 'model' }))
  if (input.backendEnv !== undefined) {
    writeFile(join(dir, 'backend-env.json'), `${JSON.stringify(input.backendEnv)}\n`)
  }
  return dir
}

export function deleteRunFiles(home: string, crewId: string, runId: string): void {
  rmSync(runFilesDir(home, crewId, runId), { recursive: true, force: true })
}
