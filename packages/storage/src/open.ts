import { mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { ArtifactFiles } from './artifacts.ts'
import { artifactFiles } from './artifacts.ts'
import type { TxChanges } from './db.ts'
import { Db, emptyChanges } from './db.ts'
import { artifactsRead, artifactsWrite } from './tables/artifacts.ts'
import { botsRead, botsWrite } from './tables/bots.ts'
import { crewsRead, crewsWrite } from './tables/crews.ts'
import { eventsRead, eventsWrite } from './tables/events.ts'
import { jobsRead, jobsWrite } from './tables/jobs.ts'
import { modelCallsRead, modelCallsWrite } from './tables/model-calls.ts'
import { runsRead, runsWrite } from './tables/runs.ts'
import { tasksRead, tasksWrite } from './tables/tasks.ts'

export type CommitSummary = TxChanges

export interface ReadTx {
  crews: ReturnType<typeof crewsRead>
  bots: ReturnType<typeof botsRead>
  tasks: ReturnType<typeof tasksRead>
  runs: ReturnType<typeof runsRead>
  events: ReturnType<typeof eventsRead>
  artifacts: ReturnType<typeof artifactsRead>
  jobs: ReturnType<typeof jobsRead>
  modelCalls: ReturnType<typeof modelCallsRead>
}

export interface Tx extends ReadTx {
  crews: ReturnType<typeof crewsWrite>
  bots: ReturnType<typeof botsWrite>
  tasks: ReturnType<typeof tasksWrite>
  runs: ReturnType<typeof runsWrite>
  events: ReturnType<typeof eventsWrite>
  artifacts: ReturnType<typeof artifactsWrite>
  jobs: ReturnType<typeof jobsWrite>
  modelCalls: ReturnType<typeof modelCallsWrite>
}

export interface CrewStore {
  readonly crewId: string
  // One SQLite transaction (BEGIN IMMEDIATE). Synchronous, because the driver is.
  // Listeners run after the commit, never inside it, and never when the transaction rolls back.
  transact<T>(fn: (tx: Tx) => T): T
  read<T>(fn: (r: ReadTx) => T): T
  onCommit(listener: (c: CommitSummary) => void): () => void
  artifacts: ArtifactFiles
  close(): void
}

const MIGRATIONS_DIR = new URL('./migrations/', import.meta.url)
const CREW_ID = /^[A-Za-z0-9_-]+$/

function migrate(db: Db): void {
  db.raw.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)')
  const applied = new Set(db.all('SELECT version FROM schema_migrations').map((r) => r.version as number))
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => /^\d{4}_.*\.sql$/.test(f))
    .sort()
  for (const file of files) {
    const version = Number(file.slice(0, 4))
    if (applied.has(version)) continue
    const sql = readFileSync(new URL(file, MIGRATIONS_DIR), 'utf8')
    db.raw.exec('BEGIN IMMEDIATE')
    try {
      // Another process may have applied it between the read above and this lock.
      if (db.get('SELECT 1 AS x FROM schema_migrations WHERE version = ?', version) === undefined) {
        db.raw.exec(sql)
        db.run('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)', version, db.now())
      }
      db.raw.exec('COMMIT')
    } catch (err) {
      db.raw.exec('ROLLBACK')
      throw err
    }
  }
}

export function openCrewStore(opts: { home: string; crewId: string; now?: () => number }): CrewStore {
  if (!CREW_ID.test(opts.crewId)) throw new Error(`storage: invalid crew id ${opts.crewId}`)
  const crewDir = join(opts.home, 'crews', opts.crewId)
  mkdirSync(crewDir, { recursive: true, mode: 0o700 })
  const raw = new DatabaseSync(join(crewDir, 'crew.db'))
  raw.exec('PRAGMA journal_mode = WAL')
  raw.exec('PRAGMA foreign_keys = ON')
  raw.exec('PRAGMA busy_timeout = 5000')
  raw.exec('PRAGMA synchronous = FULL')
  const db = new Db(raw, opts.crewId, opts.now ?? Date.now)
  try {
    migrate(db)
  } catch (err) {
    raw.close()
    throw err
  }

  const reader: ReadTx = {
    crews: crewsRead(db),
    bots: botsRead(db),
    tasks: tasksRead(db),
    runs: runsRead(db),
    events: eventsRead(db),
    artifacts: artifactsRead(db),
    jobs: jobsRead(db),
    modelCalls: modelCallsRead(db),
  }
  // One object per store, reset at each BEGIN; the event and job writers record into it.
  const changes = emptyChanges()
  const writer: Tx = {
    crews: crewsWrite(db),
    bots: botsWrite(db),
    tasks: tasksWrite(db),
    runs: runsWrite(db),
    events: eventsWrite(db, changes),
    artifacts: artifactsWrite(db),
    jobs: jobsWrite(db, changes),
    modelCalls: modelCallsWrite(db),
  }
  const listeners = new Set<(c: CommitSummary) => void>()
  let inTransaction = false

  function inside<T>(begin: string, fn: () => T): T {
    if (inTransaction) throw new Error('storage: transactions do not nest')
    inTransaction = true
    raw.exec(begin)
    try {
      const value = fn()
      raw.exec('COMMIT')
      return value
    } catch (err) {
      if (raw.isTransaction) raw.exec('ROLLBACK')
      throw err
    } finally {
      inTransaction = false
    }
  }

  return {
    crewId: opts.crewId,
    transact(fn) {
      const value = inside('BEGIN IMMEDIATE', () => {
        Object.assign(changes, emptyChanges())
        return fn(writer)
      })
      const summary: CommitSummary = { ...changes }
      for (const listener of [...listeners]) listener(summary)
      return value
    },
    read(fn) {
      return inside('BEGIN', () => fn(reader))
    },
    onCommit(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    artifacts: artifactFiles(crewDir),
    close() {
      raw.close()
    },
  }
}
