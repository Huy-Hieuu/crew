// Tool Gateway records (design 7.2): a call is recorded before it is forwarded and again when it returns.
// Arguments and results are never copied into an event; only the facts the contract names are kept.
import type { ErrorClass } from '@crew/contracts'
import { appendEvent, eventContract, iso, requireRun, requireTask, TaskServiceError } from './shared.ts'
import type { Actor, Ctx } from './shared.ts'

/** The Tool Gateway's record of a call as it arrives, before it is forwarded. Times are epoch milliseconds. */
export interface ToolCallRecord {
  call_id: string
  tool: string
  args: unknown
  decision: 'allow' | 'deny'
  received_at: number
  forwarded_at: number | null
}

/** The Tool Gateway's record of a call when it settles. `error` is the gateway's typed error, such as `denied`. */
export interface ToolReturnRecord {
  call_id: string
  ok: boolean
  error: string | null
  returned_at: number
  result_bytes: number
}

/** Registered tools that have no effect outside the Crew; any other tool counts as outward. */
const INWARD_TOOLS: Readonly<Record<string, true>> = { 'web.fetch': true, 'artifact.write': true }

/** Safe error classes for the Tool Gateway's typed errors; an unlisted error is `unknown`. */
const ERROR_CLASS: Readonly<Record<string, ErrorClass>> = {
  denied: 'permission_denied',
  refused: 'permission_denied',
  invalid_arguments: 'malformed_request',
  cancelled: 'interrupted',
  timeout: 'provider_error',
  too_many_redirects: 'provider_error',
  http_status: 'provider_error',
  fetch_failed: 'provider_error',
}

const ID = /^[a-z][a-z0-9]*_[A-Za-z0-9_-]+$/
const gateway: Actor = { kind: 'tool_gateway', ref: null }

/** The contract's call id: the gateway's id when it already has the id form, else the id behind a `call_` prefix. */
export function contractCallId(callId: string): string {
  return ID.test(callId) ? callId : `call_${callId}`
}

export function recordToolCall(ctx: Ctx, runId: string, call: ToolCallRecord): void {
  ctx.store.transact((tx) => {
    const run = requireRun(tx, runId)
    appendEvent(tx, ctx, ctx.now(), {
      type: 'run.tool_called',
      task_id: run.task_id,
      run_id: runId,
      actor: gateway,
      payload: {
        call_id: contractCallId(call.call_id),
        tool: call.tool,
        outward: !Object.hasOwn(INWARD_TOOLS, call.tool),
        received_at: iso(call.received_at),
      },
      trace_id: requireTask(tx, run.task_id).trace_id,
      idempotency_key: `tool_called:${runId}:${call.call_id}`,
    })
  })
  // The return record does not carry forwarded_at, so it is kept until the call returns.
  ctx.forwardedAt.set(`${runId}:${call.call_id}`, call.forwarded_at)
}

export function recordToolReturn(ctx: Ctx, runId: string, ret: ToolReturnRecord): void {
  const pending = `${runId}:${ret.call_id}`
  ctx.store.transact((tx) => {
    const run = requireRun(tx, runId)
    const task = requireTask(tx, run.task_id)
    const callId = contractCallId(ret.call_id)
    let outward: boolean | undefined
    for (const row of tx.events.forTask(task.id)) {
      const e = eventContract(row)
      if (e.type === 'run.tool_called' && e.run_id === runId && e.payload.call_id === callId)
        outward = e.payload.outward
    }
    if (outward === undefined) {
      throw new TaskServiceError('not_found', `task service: no recorded call ${ret.call_id} in run ${runId}`)
    }
    const forwardedAt = ctx.forwardedAt.get(pending) ?? null
    appendEvent(tx, ctx, ctx.now(), {
      type: 'run.tool_returned',
      task_id: task.id,
      run_id: runId,
      actor: gateway,
      payload: {
        call_id: callId,
        ok: ret.ok,
        // A call never forwarded had no effect; an outward call is confirmed only by a successful answer.
        effect: !outward || forwardedAt === null ? 'none' : ret.ok ? 'confirmed' : 'unknown',
        forwarded_at: forwardedAt === null ? null : iso(forwardedAt),
        returned_at: iso(ret.returned_at),
        result_artifact_id: null,
        error_class: ret.ok
          ? null
          : ret.error !== null && Object.hasOwn(ERROR_CLASS, ret.error)
            ? ERROR_CLASS[ret.error]!
            : 'unknown',
      },
      trace_id: task.trace_id,
      idempotency_key: `tool_returned:${runId}:${ret.call_id}`,
    })
  })
  ctx.forwardedAt.delete(pending)
}
