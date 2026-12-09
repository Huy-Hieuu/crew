import type { ModelCall } from '@crew/contracts'
import type { Db, SqlRow } from '../db.ts'
import { json, parse } from '../db.ts'

export type ModelCallRow = Omit<ModelCall, 'started_at' | 'ended_at'> & { started_at: number; ended_at: number }

function decode(r: SqlRow): ModelCallRow {
  return {
    id: r.id as string,
    crew_id: r.crew_id as string,
    run_id: r.run_id as string,
    started_at: r.started_at as number,
    ended_at: r.ended_at as number,
    model: r.model as string | null,
    status: r.status as number,
    input_tokens: r.input_tokens as number,
    output_tokens: r.output_tokens as number,
    cache_read_tokens: r.cache_read_tokens as number,
    cache_write_tokens: r.cache_write_tokens as number | null,
    capability: r.capability as ModelCallRow['capability'],
    provider: r.provider as string | null,
    cost_usd: r.cost_usd as number | null,
    cache_hit: r.cache_hit === 1,
    offered_tools: parse(r.offered_tools),
  }
}

export function modelCallsRead(db: Db) {
  return {
    forRun(runId: string): ModelCallRow[] {
      return db.all('SELECT * FROM model_calls WHERE run_id = ? ORDER BY started_at, id', runId).map(decode)
    },
  }
}

export function modelCallsWrite(db: Db) {
  return {
    ...modelCallsRead(db),
    insert(row: ModelCallRow): void {
      db.insert('model_calls', { ...row, cache_hit: row.cache_hit ? 1 : 0, offered_tools: json(row.offered_tools) })
    },
  }
}
