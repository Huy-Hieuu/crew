import { DatabaseSync } from 'node:sqlite'
import BetterSqlite3 from 'better-sqlite3'
import { schema } from './schema.ts'

export const drivers = ['node:sqlite', 'better-sqlite3'] as const
export type Driver = (typeof drivers)[number]
export type Sync = 'FULL' | 'NORMAL'
type Value = string | number | null

// All trial wall-clock reads, including leases and timers, use this function.
export function now(): number {
  return Date.now() + Number(process.env.CREW_CLOCK_OFFSET_MS ?? 0)
}

export interface Db {
  exec(sql: string): void
  run(sql: string, ...values: Value[]): void
  get<T>(sql: string, ...values: Value[]): T | undefined
  all<T>(sql: string, ...values: Value[]): T[]
  transaction<T>(write: () => T): T
  signal(): void
  subscribe(listener: () => void): () => void
  close(): void
}

export function openDb(path: string, driver: Driver, synchronous: Sync = 'FULL'): Db {
  const raw = driver === 'node:sqlite' ? new DatabaseSync(path) : new BetterSqlite3(path)
  const listeners = new Set<() => void>()
  const db: Db = {
    exec: (sql) => {
      raw.exec(sql)
    },
    run: (sql, ...values) => {
      raw.prepare(sql).run(...values)
    },
    get: <T>(sql: string, ...values: Value[]) => raw.prepare(sql).get(...values) as T | undefined,
    all: <T>(sql: string, ...values: Value[]) => raw.prepare(sql).all(...values) as T[],
    transaction: <T>(write: () => T): T => {
      raw.exec('BEGIN IMMEDIATE')
      try {
        const result = write()
        raw.exec('COMMIT')
        return result
      } catch (error) {
        raw.exec('ROLLBACK')
        throw error
      }
    },
    signal: () => {
      for (const listener of listeners) listener()
    },
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    close: () => {
      raw.close()
    },
  }
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA synchronous=${synchronous};`)
  db.exec(schema)
  return db
}

export function selectedDrivers(): readonly Driver[] {
  const selected = process.env.CREW_SQLITE_DRIVER
  if (!selected) return drivers
  if (!drivers.includes(selected as Driver)) throw new Error(`Unknown driver: ${selected}`)
  return [selected as Driver]
}

export function report(check: string, passed: boolean, reason: string): boolean {
  console.log(`${passed ? 'PASS' : 'FAIL'} ${check}${passed ? '' : `: ${reason}`}`)
  return passed
}
