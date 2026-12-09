import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CrewStore } from '@crew/storage'
import { openCrewStore } from '@crew/storage'
import { afterEach } from 'vitest'

// Fresh stores in temporary homes, closed and removed after each test.
export function stores(): (home?: string) => { store: CrewStore; home: string } {
  const opened: CrewStore[] = []
  const homes: string[] = []
  afterEach(() => {
    for (const s of opened.splice(0)) s.close()
    for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true })
  })
  return (home) => {
    if (home === undefined) {
      home = mkdtempSync(join(tmpdir(), 'crew-runner-'))
      homes.push(home)
    }
    const store = openCrewStore({ home, crewId: 'crew_a' })
    opened.push(store)
    return { store, home }
  }
}

export function enqueue(store: CrewStore, kind: string, runAt = Date.now(), maxAttempts = 5, payload: unknown = {}) {
  return store.transact((tx) => tx.jobs.enqueue({ kind, payload, run_at: runAt, max_attempts: maxAttempts }).id)
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

// Polls a condition; for jobs that are delayed rather than due, which idle() does not wait for.
export async function until(cond: () => boolean, timeoutMs = 10_000): Promise<void> {
  const end = Date.now() + timeoutMs
  while (!cond()) {
    if (Date.now() > end) throw new Error('until: timed out')
    await sleep(5)
  }
}
