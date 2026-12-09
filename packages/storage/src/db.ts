import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite'

export type SqlRow = Record<string, SQLInputValue>

// What the open transaction changed, read by the commit signal after COMMIT.
export interface TxChanges {
  firstSeq: number | null
  lastSeq: number | null
  jobsEnqueued: number
  nextJobAt: number | null
}

export function emptyChanges(): TxChanges {
  return { firstSeq: null, lastSeq: null, jobsEnqueued: 0, nextJobAt: null }
}

export function noteJobDue(changes: TxChanges, runAt: number): void {
  if (changes.nextJobAt === null || runAt < changes.nextJobAt) changes.nextJobAt = runAt
}

// A connection with a prepared statement cache, shared by the table modules.
export class Db {
  readonly raw: DatabaseSync
  readonly crewId: string
  readonly now: () => number
  #statements = new Map<string, StatementSync>()

  constructor(raw: DatabaseSync, crewId: string, now: () => number) {
    this.raw = raw
    this.crewId = crewId
    this.now = now
  }

  statement(sql: string): StatementSync {
    let statement = this.#statements.get(sql)
    if (statement === undefined) {
      statement = this.raw.prepare(sql)
      this.#statements.set(sql, statement)
    }
    return statement
  }

  run(sql: string, ...params: SQLInputValue[]): { changes: number; lastInsertRowid: number } {
    const result = this.statement(sql).run(...params)
    return { changes: Number(result.changes), lastInsertRowid: Number(result.lastInsertRowid) }
  }

  get(sql: string, ...params: SQLInputValue[]): SqlRow | undefined {
    return this.statement(sql).get(...params) as SqlRow | undefined
  }

  all(sql: string, ...params: SQLInputValue[]): SqlRow[] {
    return this.statement(sql).all(...params) as SqlRow[]
  }

  insert(table: string, values: SqlRow): { changes: number; lastInsertRowid: number } {
    const columns = Object.keys(values)
    const sql = `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`
    return this.run(sql, ...columns.map((c) => values[c] as SQLInputValue))
  }

  // Updates the given columns of one row; throws when the row does not exist.
  update(table: string, key: string, id: string, values: SqlRow): void {
    const columns = Object.keys(values).filter((c) => c !== key)
    if (columns.length === 0) return
    const sql = `UPDATE ${table} SET ${columns.map((c) => `${c} = ?`).join(', ')} WHERE ${key} = ?`
    const { changes } = this.run(sql, ...columns.map((c) => values[c] as SQLInputValue), id)
    if (changes !== 1) throw new Error(`${table}: no row with ${key} ${id}`)
  }
}

export function json(value: unknown): string {
  return JSON.stringify(value)
}

export function jsonOrNull(value: unknown): string | null {
  return value === null ? null : JSON.stringify(value)
}

export function parse<T>(value: SQLInputValue | undefined): T {
  return JSON.parse(value as string) as T
}

export function parseOrNull<T>(value: SQLInputValue | undefined): T | null {
  return value === null || value === undefined ? null : (JSON.parse(value as string) as T)
}

// Drops undefined fields so a partial patch only names the columns it sets.
export function defined(values: Record<string, SQLInputValue | undefined>): SqlRow {
  const out: SqlRow = {}
  for (const [k, v] of Object.entries(values)) if (v !== undefined) out[k] = v
  return out
}
