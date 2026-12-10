// The measures of GET /tasks/{task} (design 4.4): hand-off time and Tool Gateway overhead.
import type { Event, TaskMeasures } from '@crew/contracts'

/**
 * `handoff_ms`: the first model call of the task's runs (its `model_calls.started_at`, the Model Gateway's arrival time)
 * minus the `at` of the task's `task.created` event; a Phase 1 task is ready when it is created. Null before a call.
 * Each tool call's `overhead_ms`: `forwarded_at - received_at` of the Tool Gateway records; `received_at` is in its
 * `run.tool_called` event and `forwarded_at` in its `run.tool_returned` event. A call not forwarded, or not yet
 * returned, has no overhead sample.
 */
export function computeMeasures(events: readonly Event[], modelCallStarts: readonly number[]): TaskMeasures {
  const created = events.find((e) => e.type === 'task.created')
  const firstCall = modelCallStarts.length === 0 ? null : Math.min(...modelCallStarts)
  const handoff_ms = created === undefined || firstCall === null ? null : firstCall - Date.parse(created.at)

  const called = new Map<string, { tool: string; received_at: string }>()
  const tool_calls: TaskMeasures['tool_calls'] = []
  for (const e of events) {
    if (e.type === 'run.tool_called') {
      called.set(`${e.run_id}:${e.payload.call_id}`, e.payload)
    } else if (e.type === 'run.tool_returned' && e.payload.forwarded_at !== null) {
      const call = called.get(`${e.run_id}:${e.payload.call_id}`)
      if (call === undefined) continue
      tool_calls.push({
        call_id: e.payload.call_id,
        tool: call.tool,
        overhead_ms: Date.parse(e.payload.forwarded_at) - Date.parse(call.received_at),
      })
    }
  }
  return { handoff_ms, tool_calls }
}
