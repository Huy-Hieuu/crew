// A recorded event sequence of one full task, for the task page's tests: created, run, one model call, one tool call,
// output, usage, an artifact, and completed.
import type { Artifact, Event, Run, Task, TaskMeasures } from '@crew/contracts'

export const CREW = 'crew_test'
const TASK = 'task_a1'
const RUN = 'run_a1'

export const task: Task = {
  id: TASK,
  crew_id: CREW,
  root_id: TASK,
  parent_id: null,
  origin: { kind: 'owner', ref: 'owner_local' },
  assignee_bot_id: 'bot_research',
  title: 'Compare three note-taking apps',
  intent: 'Find out which of Obsidian, Logseq and Notion\nsuits a team of four.',
  spec: 'Write a short comparison as notes.md.',
  inputs: [],
  done_when: [{ check: 'artifact_exists', name: 'notes.md' }],
  authority: { tools: ['web.fetch'], token_cap: 200_000, may_delegate: false },
  depends_on: [],
  idempotency_key: 'key-1',
  state: 'queued',
  waiting_on: null,
  outcome: null,
  result: null,
}

const usage = { tokens: 0, models: [], cost: null }
const run = (state: Run['state'], extra: Partial<Run> = {}): Run => ({
  id: RUN,
  crew_id: CREW,
  task_id: TASK,
  attempt: 1,
  incarnation: 'inc_1',
  backend: 'claude-code',
  session_ref: null,
  sandbox_ref: null,
  workspace_ref: null,
  state,
  usage,
  error_class: null,
  created_at: '2026-12-10T09:00:00.100Z',
  ended_at: null,
  ...extra,
})

export const artifact: Artifact = {
  id: 'artifact_n1',
  crew_id: CREW,
  task_id: TASK,
  run_id: RUN,
  name: 'notes.md',
  media_type: 'text/markdown',
  size: 2048,
  sha256: 'f'.repeat(64),
  storage_ref: 'sha256/ff',
  trust: 'own',
  created_at: '2026-12-10T09:00:09.000Z',
}

const result = { summary: 'Notion fits best; notes.md has the comparison.', artifact_ids: [artifact.id] }

let seq = 0
function event(at: string, type: string, actor: Event['actor'], payload: object, runId: string | null = RUN): Event {
  seq += 1
  return {
    seq,
    crew_id: CREW,
    task_id: TASK,
    run_id: runId,
    at: `2026-12-10T09:00:${at}Z`,
    type,
    actor,
    payload,
    trace_id: 'trace_1',
    idempotency_key: `${type}:${seq}`,
  } as Event
}

const owner = { kind: 'owner', ref: 'owner_local' } as const
const supervisor = { kind: 'supervisor', ref: null } as const
const runner = { kind: 'agent_runner', ref: 'bot_research' } as const
const models = { kind: 'model_gateway', ref: null } as const
const tools = { kind: 'tool_gateway', ref: null } as const

export const events: Event[] = [
  event('00.000', 'task.created', owner, { task }, null),
  event('00.050', 'task.state_changed', supervisor, { from: 'queued', task: { ...task, state: 'running' } }, null),
  event('00.100', 'run.created', supervisor, { run: run('starting') }),
  event('00.300', 'run.sandbox_assigned', supervisor, { run: run('starting', { sandbox_ref: 'sbx_1' }) }),
  event('01.000', 'run.started', runner, { run: run('running') }),
  event('01.200', 'run.model_called', models, {
    request_id: 'req_1',
    capability: 'chat',
    model: 'claude-sonnet-4-6',
    received_at: '2026-12-10T09:00:01.200Z',
  }),
  event('03.000', 'run.model_returned', models, {
    request_id: 'req_1',
    usage: {
      id: 'mc_1',
      crew_id: CREW,
      run_id: RUN,
      started_at: '2026-12-10T09:00:01.200Z',
      ended_at: '2026-12-10T09:00:03.000Z',
      model: 'claude-sonnet-4-6',
      status: 200,
      input_tokens: 1200,
      output_tokens: 300,
      cache_read_tokens: 0,
      cache_write_tokens: null,
      capability: 'chat',
      provider: 'anthropic',
      cost_usd: 0.0081,
      cache_hit: false,
      offered_tools: ['web.fetch'],
    },
  }),
  event('03.100', 'run.tool_called', tools, {
    call_id: 'call_1',
    tool: 'web.fetch',
    outward: true,
    received_at: '2026-12-10T09:00:03.100Z',
  }),
  event('04.000', 'run.tool_returned', tools, {
    call_id: 'call_1',
    ok: true,
    effect: 'none',
    forwarded_at: '2026-12-10T09:00:03.104Z',
    returned_at: '2026-12-10T09:00:04.000Z',
    result_artifact_id: null,
    error_class: null,
  }),
  event('08.000', 'run.output', runner, { text: 'Comparing the three apps now.' }),
  event('08.500', 'run.usage', runner, {
    turn_id: 'turn_1',
    delta: {
      tokens: 1500,
      models: [
        {
          model: 'claude-sonnet-4-6',
          input_tokens: 1200,
          output_tokens: 300,
          cache_read_tokens: 0,
          cache_write_tokens: null,
        },
      ],
      cost: 0.0081,
    },
    run: run('running', { usage: { tokens: 1500, models: [], cost: 0.0081 } }),
  }),
  event('09.000', 'artifact.stored', runner, { artifact }),
  event('09.500', 'run.ended', runner, {
    run: run('ended', { ended_at: '2026-12-10T09:00:09.500Z' }),
    end: { kind: 'completed', result },
  }),
  event(
    '09.600',
    'task.state_changed',
    supervisor,
    { from: 'running', task: { ...task, state: 'completed', result } },
    null,
  ),
]

/** What GET /tasks/{task} answers for the finished task. */
export const measures: TaskMeasures = {
  handoff_ms: 1200,
  tool_calls: [{ call_id: 'call_1', tool: 'web.fetch', overhead_ms: 4 }],
}
