import { validateRunEventReport, type RunEvent } from '@crew/contracts'
import { describe, expect, test } from 'vitest'
import {
  FIXTURE_SESSION_ID,
  fixtureLines,
  parseFixture,
  parseLines,
  sessionRefFor,
  type FixtureName,
} from '../test/fixtures.ts'

const started: RunEvent = { type: 'started', session_ref: sessionRefFor(FIXTURE_SESSION_ID) }
const fetchCall: RunEvent = { type: 'tool_call', call_id: 'toolu_01', tool: 'mcp__crew__web_fetch', outward: false }
const firstOutput: RunEvent = { type: 'output', text: 'I will read the vendor page first.' }

function terminals(events: RunEvent[]) {
  return events.filter((event) => event.type === 'completed' || event.type === 'failed')
}

const expected: Record<FixtureName, RunEvent[]> = {
  success: [
    started,
    firstOutput,
    fetchCall,
    { type: 'tool_result', call_id: 'toolu_01', ok: true },
    { type: 'tool_call', call_id: 'toolu_02', tool: 'mcp__crew__artifact_write', outward: false },
    { type: 'tool_result', call_id: 'toolu_02', ok: true },
    { type: 'output', text: 'Saved the comparison as comparison.md.' },
    {
      type: 'usage',
      turn_id: 'turn_5d0a6f0e-0000-4000-8000-000000000008',
      tokens: 30 + 150 + 2400 + 1200 + 400 + 20,
      models: [
        {
          model: 'claude-sonnet-4-6',
          input_tokens: 30,
          output_tokens: 150,
          cache_read_tokens: 2400,
          cache_write_tokens: 1200,
        },
        {
          model: 'claude-haiku-4-5',
          input_tokens: 400,
          output_tokens: 20,
          cache_read_tokens: 0,
          cache_write_tokens: 0,
        },
      ],
      cost: null,
    },
    { type: 'turn_ended', turn_id: 'turn_5d0a6f0e-0000-4000-8000-000000000008' },
    { type: 'completed', result: { summary: 'Saved the comparison as comparison.md.', artifact_ids: [] } },
  ],
  'killed-mid-turn': [started, firstOutput, fetchCall, { type: 'failed', error_class: 'process_lost', retry_at: null }],
  'auth-failure': [started, { type: 'failed', error_class: 'login_expired', retry_at: null }],
  'usage-limit': [
    started,
    { type: 'failed', error_class: 'plan_limit', retry_at: new Date(1765400400 * 1000).toISOString() },
  ],
  'provider-error': [
    started,
    firstOutput,
    {
      type: 'usage',
      turn_id: 'turn_5d0a6f0e-0000-4000-8000-000000000032',
      tokens: 10 + 12 + 1200,
      models: [
        {
          model: 'claude-sonnet-4-6',
          input_tokens: 10,
          output_tokens: 12,
          cache_read_tokens: 0,
          cache_write_tokens: 1200,
        },
      ],
      cost: null,
    },
    { type: 'failed', error_class: 'provider_error', retry_at: null },
  ],
}

describe('fixtures to RunEvent', () => {
  for (const [name, events] of Object.entries(expected) as [FixtureName, RunEvent[]][]) {
    test(`${name} yields the expected sequence, ending in exactly one completed or failed`, () => {
      const parsed = parseFixture(name)
      expect(parsed).toEqual(events)
      expect(terminals(parsed)).toHaveLength(1)
      expect(parsed.at(-1)).toBe(terminals(parsed)[0])
    })
  }

  test('every event of every fixture is valid in a run event report', () => {
    for (const name of Object.keys(expected) as FixtureName[]) {
      const events = parseFixture(name).map((event, i) => ({ local_seq: i + 1, event }))
      expect(validateRunEventReport({ incarnation: 'inc_1', events }), name).toEqual({
        ok: true,
        value: expect.anything(),
      })
    }
  })

  test('the usage counts each model once and never adds the aggregate usage', () => {
    const usage = parseFixture('success').find((event) => event.type === 'usage')
    // The aggregate `usage` of the result covers only the main model (3780); modelUsage adds the side model.
    expect(usage).toMatchObject({ tokens: 4200 })
  })

  test('the diagnostic text of an error assistant message is never output', () => {
    for (const name of ['auth-failure', 'usage-limit', 'provider-error'] as const) {
      const outputs = parseFixture(name).filter((event) => event.type === 'output')
      expect(outputs.map((event) => event.type === 'output' && event.text).join()).not.toMatch(/limit|API|login/i)
    }
  })
})

describe('edge cases', () => {
  const success = fixtureLines('success')
  const withGarbage = [...success.slice(0, 3), 'not json at all', ...success.slice(3)]

  test('an unparseable line is output when the process exits zero', () => {
    const events = parseLines(withGarbage, { code: 0, signal: null })
    expect(events).toContainEqual({ type: 'output', text: 'not json at all' })
    expect(events.at(-1)?.type).toBe('completed')
    expect(terminals(events)).toHaveLength(1)
  })

  test('an unparseable line fails the run with provider_error when the process exits non-zero', () => {
    const events = parseLines(withGarbage, { code: 1, signal: null })
    expect(
      events.filter((event) => event.type === 'output').map((event) => event.type === 'output' && event.text),
    ).not.toContain('not json at all')
    expect(terminals(events)).toEqual([{ type: 'failed', error_class: 'provider_error', retry_at: null }])
    expect(events.at(-1)?.type).toBe('failed')
  })

  test('an unparseable line followed by no result and a non-zero exit fails with provider_error', () => {
    const events = parseLines([success[1]!, '{"truncated":'], { code: 1, signal: null })
    expect(events).toEqual([started, { type: 'failed', error_class: 'provider_error', retry_at: null }])
  })

  test('a process that exits without a final result fails', () => {
    const lines = success.slice(0, -1)
    expect(parseLines(lines, { code: 0, signal: null }).at(-1)).toEqual({
      type: 'failed',
      error_class: 'protocol_error',
      retry_at: null,
    })
    expect(parseLines(lines, { code: 1, signal: null }).at(-1)).toEqual({
      type: 'failed',
      error_class: 'provider_error',
      retry_at: null,
    })
    expect(parseLines(lines, { code: null, signal: 'SIGTERM', stoppedBy: 'stop' }).at(-1)).toEqual({
      type: 'failed',
      error_class: 'interrupted',
      retry_at: null,
    })
  })

  test('an absent cache-write count is unknown, not zero', () => {
    const result = JSON.stringify({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: 'done',
      modelUsage: { 'claude-sonnet-4-6': { inputTokens: 5, outputTokens: 7, cacheReadInputTokens: 3 } },
    })
    const usage = parseLines([success[1]!, result], { code: 0, signal: null }).find((event) => event.type === 'usage')
    expect(usage).toEqual({
      type: 'usage',
      turn_id: 'turn_1',
      tokens: 15,
      models: [
        {
          model: 'claude-sonnet-4-6',
          input_tokens: 5,
          output_tokens: 7,
          cache_read_tokens: 3,
          cache_write_tokens: null,
        },
      ],
      cost: null,
    })
  })

  test('a failed tool result maps to ok false and an unregistered tool counts as outward', () => {
    const lines = [
      success[1]!,
      JSON.stringify({
        type: 'assistant',
        message: { content: [{ type: 'tool_use', id: 'toolu_9', name: 'mcp__crew__send_mail', input: {} }] },
      }),
      JSON.stringify({
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_9', is_error: true, content: 'no' }] },
      }),
    ]
    const events = parseLines(lines, { code: null, signal: 'SIGKILL' })
    expect(events.slice(1, 3)).toEqual([
      { type: 'tool_call', call_id: 'toolu_9', tool: 'mcp__crew__send_mail', outward: true },
      { type: 'tool_result', call_id: 'toolu_9', ok: false },
    ])
  })

  test('lines after the final result are ignored', () => {
    const events = parseLines([...success, success[3]!], { code: 0, signal: null })
    expect(terminals(events)).toHaveLength(1)
    expect(events.at(-1)?.type).toBe('completed')
  })
})
