import { describe, expect, it } from 'vitest'
import type { Event } from '@crew/contracts'
import { computeMeasures } from './measures.ts'

let seq = 0
function event(type: string, at: string, payload: object, runId: string | null = 'run_1'): Event {
  return {
    seq: ++seq,
    crew_id: 'crew_local',
    task_id: 'task_1',
    run_id: runId,
    type,
    actor: { kind: 'tool_gateway', ref: null },
    payload,
    trace_id: 'trace_1',
    idempotency_key: `k${seq}`,
    at,
  } as Event
}

const called = (callId: string, tool: string, receivedAt: string, runId = 'run_1') =>
  event('run.tool_called', receivedAt, { call_id: callId, tool, outward: false, received_at: receivedAt }, runId)

const returned = (callId: string, forwardedAt: string | null, runId = 'run_1') =>
  event(
    'run.tool_returned',
    '2026-12-10T10:00:09.000Z',
    {
      call_id: callId,
      ok: forwardedAt !== null,
      effect: 'none',
      forwarded_at: forwardedAt,
      returned_at: '2026-12-10T10:00:09.000Z',
      result_artifact_id: null,
      error_class: forwardedAt === null ? 'permission_denied' : null,
    },
    runId,
  )

const events: Event[] = [
  event('task.created', '2026-12-10T10:00:00.120Z', {}, null),
  event('run.created', '2026-12-10T10:00:00.130Z', {}),
  called('call_fetch', 'web.fetch', '2026-12-10T10:00:02.000Z'),
  called('call_denied', 'shell.run', '2026-12-10T10:00:02.500Z'),
  returned('call_denied', null),
  returned('call_fetch', '2026-12-10T10:00:02.004Z'),
  called('call_write', 'artifact.write', '2026-12-10T10:00:03.010Z'),
  returned('call_write', '2026-12-10T10:00:03.011Z'),
  // Still in flight: no overhead sample yet.
  called('call_open', 'web.fetch', '2026-12-10T10:00:04.000Z'),
]

describe('computeMeasures', () => {
  it('computes the hand-off time from the first model call and each returned call overhead exactly', () => {
    const modelCallStarts = [Date.parse('2026-12-10T10:00:03.500Z'), Date.parse('2026-12-10T10:00:01.457Z')]
    expect(computeMeasures(events, modelCallStarts)).toEqual({
      handoff_ms: 1337,
      tool_calls: [
        { call_id: 'call_fetch', tool: 'web.fetch', overhead_ms: 4 },
        { call_id: 'call_write', tool: 'artifact.write', overhead_ms: 1 },
      ],
    })
  })

  it('has no hand-off time before the first model call', () => {
    expect(computeMeasures(events, []).handoff_ms).toBeNull()
  })

  it('matches a return only with the call of its own run', () => {
    const other = [
      called('call_x', 'web.fetch', '2026-12-10T10:00:02.000Z', 'run_1'),
      returned('call_x', '2026-12-10T10:00:02.009Z', 'run_2'),
    ]
    expect(computeMeasures(other, []).tool_calls).toEqual([])
  })
})
