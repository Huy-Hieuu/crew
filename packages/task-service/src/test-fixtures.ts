import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach } from 'vitest'
import type { NewTask, RunEventReport, SessionRef } from '@crew/contracts'
import { openCrewStore } from '@crew/storage'
import type { CrewStore } from '@crew/storage'
import { createTaskService } from './service.ts'
import type { TaskService } from './service.ts'
import type { ModelCallRecord } from './model-calls.ts'
import type { Actor } from './shared.ts'

export const CREW_ID = 'crew_1'
export const BOT_ID = 'bot_1'
export const OWNER: Actor = { kind: 'owner', ref: 'owner_local' }
export const SUPERVISOR: Actor = { kind: 'supervisor', ref: null }

export interface Fixture {
  home: string
  store: CrewStore
  svc: TaskService
  /** A second connection to the same database, for reading and damaging it outside the Task Service. */
  db: DatabaseSync
}

// A fresh home directory and Task Service per test, with a stepping clock and counting ids.
export function fixtures(): (opts?: { store?: (s: CrewStore) => CrewStore }) => Fixture {
  const open: Fixture[] = []
  afterEach(() => {
    for (const f of open.splice(0)) {
      f.db.close()
      f.store.close()
      rmSync(f.home, { recursive: true, force: true })
    }
  })
  return (opts = {}) => {
    const home = mkdtempSync(join(tmpdir(), 'crew-task-service-'))
    const store = openCrewStore({ home, crewId: CREW_ID })
    let clock = Date.UTC(2026, 0, 1)
    let n = 0
    const svc = createTaskService(opts.store ? opts.store(store) : store, {
      now: () => (clock += 1),
      newId: (prefix) => `${prefix}_${++n}`,
    })
    const db = new DatabaseSync(join(home, 'crews', CREW_ID, 'crew.db'))
    const f = { home, store, svc, db }
    open.push(f)
    return f
  }
}

export function setup(svc: TaskService): void {
  svc.ensureCrew({ id: CREW_ID, name: 'Crew', owner: 'owner_local', concurrency_cap: 1 })
  svc.ensureBot({
    id: BOT_ID,
    role: 'agent',
    name: 'Researcher',
    mission: 'Find things out.',
    backend: 'claude-code',
    model: 'claude-sonnet',
    permission_profile: { tools: ['web.fetch', 'artifact.write'] },
    volume_ref: 'vol_bot_1',
    created_by: 'owner_local',
  })
}

export function newTask(): NewTask {
  return {
    assignee_bot_id: BOT_ID,
    title: 'Summarize',
    intent: 'Know the gist.',
    spec: 'Write a summary.',
    inputs: [],
    done_when: [{ check: 'artifact_exists', name: 'summary.md' }],
    authority: { tools: ['web.fetch'], token_cap: 1000, may_delegate: false },
  }
}

export function sessionRef(): SessionRef {
  return {
    backend: 'claude-code',
    bot_id: BOT_ID,
    volume_ref: 'vol_bot_1',
    session_id: 'sess-1',
    session_path: 'sessions/sess-1',
  }
}

/** The full report of one run: started, output, usage and completed, with local_seq 1 to 4. */
export function fullReport(incarnation: string): RunEventReport {
  return {
    incarnation,
    events: [
      { local_seq: 1, event: { type: 'started', session_ref: sessionRef() } },
      { local_seq: 2, event: { type: 'output', text: 'Working on it.' } },
      {
        local_seq: 3,
        event: {
          type: 'usage',
          turn_id: 'turn_1',
          tokens: 150,
          models: [
            {
              model: 'claude-sonnet',
              input_tokens: 100,
              output_tokens: 40,
              cache_read_tokens: 10,
              cache_write_tokens: 0,
            },
          ],
          cost: null,
        },
      },
      { local_seq: 4, event: { type: 'completed', result: { summary: 'Done.', artifact_ids: [] } } },
    ],
  }
}

export function count(db: DatabaseSync, table: string): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n
}

/** Every row of every domain table, for comparing the database before and after an operation. */
export function dump(db: DatabaseSync): string {
  const tables = ['crews', 'bots', 'tasks', 'runs', 'events', 'artifacts', 'jobs']
  return JSON.stringify(tables.map((t) => db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()))
}

/** A finished Model Gateway call of the run, as the gateway's sink reports it. */
export function modelCall(runId: string): ModelCallRecord {
  return {
    crew_id: CREW_ID,
    run_id: runId,
    started_at: Date.UTC(2026, 0, 1, 0, 0, 0, 10),
    ended_at: Date.UTC(2026, 0, 1, 0, 0, 1, 0),
    capability: 'chat',
    provider: 'anthropic',
    model: 'claude-sonnet-4-6',
    status: 200,
    input_tokens: 25,
    output_tokens: 7,
    cache_read_tokens: 300,
    cache_write_tokens: 40,
    cost_usd: null,
    cache_hit: false,
    offered_tools: ['mcp__crew__web_fetch', 'mcp__crew__artifact_write'],
  }
}
