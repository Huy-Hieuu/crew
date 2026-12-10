import { describe, expect, it } from 'vitest'
import { artifact, events, measures, task } from './fixture'
import { applyEvents, buildTimeline, emptyCrew, taskList, withListed } from './timeline'

const bots = new Map([['bot_research', 'Research']])

describe('buildTimeline', () => {
  it('folds a recorded full task into the expected rows', () => {
    const timeline = buildTimeline({ events, measures, artifacts: [artifact], bots })
    expect(timeline.rows.map(({ seq, type, kind, actor, summary }) => ({ seq, type, kind, actor, summary }))).toEqual([
      { seq: 1, type: 'task.created', kind: 'state', actor: 'Owner', summary: 'Created, assigned to Research' },
      { seq: 2, type: 'task.state_changed', kind: 'state', actor: 'Supervisor', summary: 'queued to running' },
      { seq: 3, type: 'run.created', kind: 'run', actor: 'Supervisor', summary: 'Attempt 1 created on claude-code' },
      {
        seq: 4,
        type: 'run.sandbox_assigned',
        kind: 'run',
        actor: 'Supervisor',
        summary: 'Sandbox assigned to attempt 1',
      },
      { seq: 5, type: 'run.started', kind: 'run', actor: 'Agent Runner', summary: 'Attempt 1 started' },
      {
        seq: 6,
        type: 'run.model_called',
        kind: 'model',
        actor: 'Model Gateway',
        summary: 'chat call to claude-sonnet-4-6',
      },
      {
        seq: 7,
        type: 'run.model_returned',
        kind: 'model',
        actor: 'Model Gateway',
        summary: '1,200 tokens in, 300 out',
      },
      {
        seq: 8,
        type: 'run.tool_called',
        kind: 'tool',
        actor: 'Tool Gateway',
        summary: 'Called web.fetch, reaches outside the sandbox',
      },
      { seq: 9, type: 'run.tool_returned', kind: 'tool', actor: 'Tool Gateway', summary: 'web.fetch returned' },
      { seq: 10, type: 'run.output', kind: 'output', actor: 'Agent Runner', summary: 'Comparing the three apps now.' },
      { seq: 11, type: 'run.usage', kind: 'usage', actor: 'Agent Runner', summary: '1,500 tokens, $0.0081' },
      {
        seq: 12,
        type: 'artifact.stored',
        kind: 'artifact',
        actor: 'Agent Runner',
        summary: 'Stored notes.md, text/markdown, 2.0 KB',
      },
      {
        seq: 13,
        type: 'run.ended',
        kind: 'run',
        actor: 'Agent Runner',
        summary: 'Attempt 1 completed: Notion fits best; notes.md has the comparison.',
      },
      { seq: 14, type: 'task.state_changed', kind: 'state', actor: 'Supervisor', summary: 'running to completed' },
    ])

    // State changes carry the new state, so the page marks them; tool calls carry the tool and its overhead.
    expect(timeline.rows.filter((row) => row.state).map((row) => [row.seq, row.from, row.state])).toEqual([
      [1, undefined, 'queued'],
      [2, 'queued', 'running'],
      [14, 'running', 'completed'],
    ])
    const tool = { call_id: 'call_1', tool: 'web.fetch', outward: true, overhead_ms: 4, ok: true }
    expect(timeline.rows[7]!.tool).toEqual(tool)
    expect(timeline.rows[8]!.tool).toEqual(tool)
    expect(timeline.rows[11]!.artifact_id).toBe(artifact.id)
    expect(timeline.rows[4]!.actor_ref).toBe('Research')

    expect(timeline.usage).toEqual({
      tokens: 1500,
      input_tokens: 1200,
      output_tokens: 300,
      cost: 0.0081,
      model_calls: 1,
      tool_calls: 1,
    })
    expect(timeline.artifacts).toEqual([artifact])
    expect(timeline.handoff_ms).toBe(1200)
    expect(timeline.last_seq).toBe(14)
  })

  it('shows an event delivered twice once', () => {
    const twice = [...events.slice(0, 9), events[7]!, events[8]!, ...events.slice(9), events[13]!]
    const once = buildTimeline({ events, measures, bots })
    const timeline = buildTimeline({ events: twice, measures, bots })
    expect(timeline.rows).toEqual(once.rows)
    expect(timeline.usage).toEqual(once.usage)
  })

  it('places events that arrive out of order by seq', () => {
    const shuffled = [events[13]!, events[2]!, events[0]!, events[10]!, ...events.slice(3, 10), events[1]!]
    shuffled.push(...events.slice(11, 13))
    const timeline = buildTimeline({ events: shuffled, measures, bots })
    expect(timeline.rows.map((row) => row.seq)).toEqual(events.map((event) => event.seq))
    expect(timeline.rows).toEqual(buildTimeline({ events, measures, bots }).rows)
  })

  it('times a tool call from its own events before the measures include it', () => {
    const timeline = buildTimeline({ events, measures: null, bots })
    expect(timeline.rows[7]!.tool?.overhead_ms).toBe(4)
    expect(timeline.handoff_ms).toBe(1200)
  })
})

describe('the live task list', () => {
  it('follows the stream, newest first, and ignores events it has already applied', () => {
    const listed = { ...task, created_at: '2026-12-10T09:00:00.000Z', updated_at: '2026-12-10T09:00:00.000Z' }
    const older = { ...listed, id: 'task_a0', title: 'Older', created_at: '2026-12-09T09:00:00.000Z' }
    let live = withListed(emptyCrew, [listed, older])
    live = applyEvents(live, events.slice(0, 8))
    live = applyEvents(live, events.slice(4))
    expect(live.last_seq).toBe(14)
    expect(live.events.get(task.id)!.map((event) => event.seq)).toEqual(events.map((event) => event.seq))

    const items = taskList(live)
    expect(items.map((item) => item.task.id)).toEqual(['task_a1', 'task_a0'])
    expect(items[0]!.task.state).toBe('completed')
    expect(items[0]!.status).toEqual({ activity: 'completed', text: 'completed' })
    expect(items[0]!.task.created_at).toBe(listed.created_at)
    expect(items[0]!.handoff_ms).toBe(1200)
  })
})
