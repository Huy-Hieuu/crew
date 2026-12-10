// Model Gateway records (docs/contracts/README.md "Usage accounting"): one model_calls row per call, written in the
// same transaction as its run.model_called and run.model_returned events, so the row can be rebuilt from events.
import type { ModelCall } from '@crew/contracts'
import type { ModelCallRow } from '@crew/storage'
import { appendEvent, iso, requireRun, requireTask } from './shared.ts'
import type { Actor, Ctx } from './shared.ts'

/** A finished call as the Model Gateway reports it; times are epoch milliseconds. */
export type ModelCallRecord = Omit<ModelCallRow, 'id'>

const gateway: Actor = { kind: 'model_gateway', ref: null }

/** Records one call; answers its id. The pass-through lane reports a call once, when it has ended. */
export function recordModelCall(ctx: Ctx, call: ModelCallRecord): string {
  const id = ctx.newId('mc')
  const at = ctx.now()
  ctx.store.transact((tx) => {
    const run = requireRun(tx, call.run_id)
    const traceId = requireTask(tx, run.task_id).trace_id
    tx.modelCalls.insert({ ...call, id })
    const usage: ModelCall = { ...call, id, started_at: iso(call.started_at), ended_at: iso(call.ended_at) }
    // Both events commit when the call has ended; received_at keeps the arrival time hand-off time ends at.
    appendEvent(tx, ctx, at, {
      type: 'run.model_called',
      task_id: run.task_id,
      run_id: run.id,
      actor: gateway,
      payload: { request_id: id, capability: call.capability, model: call.model, received_at: iso(call.started_at) },
      trace_id: traceId,
      idempotency_key: `model_called:${id}`,
    })
    appendEvent(tx, ctx, at, {
      type: 'run.model_returned',
      task_id: run.task_id,
      run_id: run.id,
      actor: gateway,
      payload: { request_id: id, usage },
      trace_id: traceId,
      idempotency_key: `model_returned:${id}`,
    })
  })
  return id
}
