import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { openCrewStore } from './index.ts'
import { bot, tempHome } from './test-fixtures.ts'

const newHome = tempHome()

describe('openCrewStore', () => {
  it('creates the directory and database, migrates once, and reopens without change', () => {
    const home = join(newHome(), 'nested', 'home')
    const store = openCrewStore({ home, crewId: 'crew_a', now: () => 42 })
    const dbPath = join(home, 'crews', 'crew_a', 'crew.db')
    expect(existsSync(dbPath)).toBe(true)
    expect(statSync(join(home, 'crews', 'crew_a')).isDirectory()).toBe(true)
    store.transact((tx) => tx.bots.insert(bot('crew_a')))
    store.close()

    const inspect = () => {
      const db = new DatabaseSync(dbPath, { readOnly: true })
      try {
        return {
          migrations: db.prepare('SELECT version, applied_at FROM schema_migrations').all(),
          tables: db
            .prepare("SELECT name, sql FROM sqlite_master WHERE type IN ('table', 'index') ORDER BY name")
            .all(),
          journal: db.prepare('PRAGMA journal_mode').get(),
        }
      } finally {
        db.close()
      }
    }
    const first = inspect()
    expect(first.migrations).toEqual([{ version: 1, applied_at: 42 }])
    expect(first.journal).toEqual({ journal_mode: 'wal' })
    expect(first.tables.map((t) => t.name)).toEqual(
      expect.arrayContaining(['crews', 'bots', 'tasks', 'runs', 'events', 'artifacts', 'jobs', 'model_calls']),
    )

    const again = openCrewStore({ home, crewId: 'crew_a', now: () => 99 })
    expect(again.read((r) => r.bots.list())).toEqual([bot('crew_a')])
    expect(again.read((r) => r.events.lastSeq())).toBe(0)
    again.close()
    expect(inspect()).toEqual(first)
  })

  it('sets the chosen pragmas on the connection', () => {
    const home = newHome()
    openCrewStore({ home, crewId: 'crew_a' }).close()
    const store = openCrewStore({ home, crewId: 'crew_a' })
    // A foreign key violation proves foreign_keys is on for this connection.
    expect(() =>
      store.transact((tx) =>
        tx.runs.insert({
          id: 'run_x',
          crew_id: 'crew_a',
          task_id: 'no_such_task',
          attempt: 1,
          incarnation: 'inc',
          backend: 'claude-code',
          session_ref: null,
          sandbox_ref: null,
          workspace_ref: null,
          state: 'starting',
          last_heartbeat_at: null,
          usage: { tokens: 0, models: [], cost: null },
          error_class: null,
          created_at: 1,
          ended_at: null,
        }),
      ),
    ).toThrow(/FOREIGN KEY/)
    store.close()
  })

  it('refuses a crew id that is not a plain name', () => {
    expect(() => openCrewStore({ home: newHome(), crewId: '../escape' })).toThrow(/invalid crew id/)
  })
})
