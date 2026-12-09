import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { performance } from 'node:perf_hooks'
import { Ajv2020 } from 'ajv/dist/2020.js'
import { default as addFormats } from 'ajv-formats'
import type { ValidateFunction } from 'ajv'
import type {
  Capabilities,
  ExecutionBackend,
  RunEvent,
  RunEventReport,
  RunSpec,
  SessionRef,
} from '../../../docs/contracts/execution-backend.ts'

async function main() {
  const directory = new URL('../../../docs/contracts/', import.meta.url)
  const ajv = new Ajv2020({ allErrors: true, strict: true })
  // The CommonJS package exports a callable default in Node's ESM interop.
  addFormats.default(ajv)
  const names = ['task', 'event', 'run-event-report'] as const
  const validators = new Map<string, ValidateFunction>()
  let failures = 0
  function check(name: string, body: () => void) {
    try {
      body()
      console.log(`PASS ${name}`)
    } catch {
      // Do not print input values or arbitrary vendor diagnostics.
      failures++
      console.log(`FAIL ${name}: contract assertion failed`)
    }
  }
  async function read(path: string) {
    return JSON.parse(await readFile(new URL(path, directory), 'utf8'))
  }
  const compileStart = performance.now()
  for (const name of names) ajv.addSchema(await read(`${name}.schema.json`))
  for (const name of names) {
    const validate = ajv.getSchema(`https://crew.invalid/contracts/${name}.schema.json`)
    assert.ok(validate)
    validators.set(name, validate)
  }
  console.log(`TIMING schema_load_and_compile_ms=${(performance.now() - compileStart).toFixed(3)}`)
  function accepts(name: string, value: unknown) {
    const validate = validators.get(name)
    assert.ok(validate)
    return validate(value)
  }
  const examples = new Map<string, Record<string, unknown>>()
  for (const file of (await readdir(new URL('examples/', directory))).sort()) {
    const match = /^(task|event|run-event-report)\.(valid|invalid)\.json$/.exec(file)
    assert.ok(match, 'Every example must declare its schema and expected verdict')
    const value = await read(`examples/${file}`)
    examples.set(file, value)
    check(`${file} ${match[2] === 'valid' ? 'accepted' : 'refused'}`, () => {
      assert.equal(accepts(match[1]!, value), match[2] === 'valid')
    })
  }
  for (const name of names) {
    check(`${name} has both example verdicts`, () => {
      assert.ok(examples.has(`${name}.valid.json`))
      assert.ok(examples.has(`${name}.invalid.json`))
    })
  }
  const task = examples.get('task.valid.json')!
  const envelope = examples.get('event.valid.json')!
  const session: SessionRef = {
    backend: 'fixture',
    bot_id: 'bot_demo',
    volume_ref: 'volume_demo',
    session_id: 'session_demo',
    session_path: 'sessions/demo',
  }
  const usage: RunEvent = {
    type: 'usage',
    turn_id: 'turn_demo',
    tokens: 30,
    models: [
      { model: 'fixture-model', input_tokens: 16, output_tokens: 6, cache_read_tokens: 8, cache_write_tokens: 0 },
    ],
    cost: null,
  }
  const events: RunEvent[] = [
    { type: 'started', session_ref: session },
    { type: 'output', text: 'Fixture output' },
    { type: 'tool_call', call_id: 'call_demo', tool: 'web_fetch', outward: false },
    { type: 'tool_result', call_id: 'call_demo', ok: true },
    { type: 'approval_request', action: { call_id: 'call_demo', tool: 'web_fetch', outward: false } },
    usage,
    { type: 'turn_ended', turn_id: 'turn_demo' },
    { type: 'completed', result: { summary: 'Fixture complete', artifact_ids: ['art_demo'] } },
    { type: 'failed', error_class: 'login_expired', retry_at: null },
  ]
  for (const event of events) {
    const report: RunEventReport = { incarnation: 'inc_fixture', events: [{ local_seq: 1, event }] }
    check(`typed RunEvent ${event.type} accepted`, () => assert.ok(accepts('run-event-report', report)))
  }
  check('empty report accepted as heartbeat', () => {
    assert.ok(accepts('run-event-report', { incarnation: 'inc_fixture', events: [] } satisfies RunEventReport))
  })
  check('untrusted report cannot choose commit time', () => {
    assert.equal(accepts('run-event-report', { incarnation: 'inc_fixture', events: [], at: envelope.at }), false)
  })
  check('report rejects missing incarnation', () => assert.equal(accepts('run-event-report', { events: [] }), false))
  check('report rejects fractional sequence', () => {
    assert.equal(
      accepts('run-event-report', { incarnation: 'inc_fixture', events: [{ local_seq: 1.5, event: usage }] }),
      false,
    )
  })
  check('unknown event type refused', () =>
    assert.equal(accepts('event', { ...envelope, type: 'task.unknown' }), false),
  )
  check('event payload must match type', () =>
    assert.equal(accepts('event', { ...envelope, type: 'run.output' }), false),
  )
  check('invalid calendar time refused', () => {
    assert.equal(accepts('event', { ...envelope, at: '2026-02-30T00:00:00.000Z' }), false)
  })
  check('non-UTC time refused', () => {
    assert.equal(accepts('event', { ...envelope, at: '2026-12-09T01:00:00.000+01:00' }), false)
  })
  for (const [name, patch] of [
    ['nonwaiting task with wait', { waiting_on: 'timer' }],
    ['failed task without outcome', { state: 'failed' }],
    ['completed task without result', { state: 'completed' }],
    ['queued task with result', { result: { summary: 'premature', artifact_ids: [] } }],
    ['unknown property', { credential: 'fixture-only-forbidden-field' }],
  ] as const) {
    check(`${name} refused`, () => assert.equal(accepts('task', { ...task, ...patch }), false))
  }
  check('completed task accepted', () => {
    assert.ok(
      accepts('task', {
        ...task,
        state: 'completed',
        result: { summary: 'Fixture complete', artifact_ids: ['art_demo'] },
      }),
    )
  })
  check('waiting task accepted', () => assert.ok(accepts('task', { ...task, state: 'waiting', waiting_on: 'timer' })))
  check('failed task accepted', () =>
    assert.ok(accepts('task', { ...task, state: 'failed', outcome: 'provider_error' })),
  )
  check('negative usage refused', () => {
    assert.equal(
      accepts('run-event-report', {
        incarnation: 'inc_fixture',
        events: [{ local_seq: 1, event: { ...usage, tokens: -1 } }],
      }),
      false,
    )
  })
  check('volume traversal refused', () => {
    assert.equal(
      accepts('run-event-report', {
        incarnation: 'inc_fixture',
        events: [{ local_seq: 1, event: { type: 'started', session_ref: { ...session, session_path: '../login' } } }],
      }),
      false,
    )
  })

  const at = '2026-12-09T00:00:00.000Z'
  const totals = { tokens: 0, models: [], cost: null }
  const run = {
    id: 'run_demo',
    crew_id: 'crew_demo',
    task_id: 'task_demo',
    attempt: 1,
    incarnation: 'inc_fixture',
    backend: 'fixture',
    session_ref: null,
    sandbox_ref: null,
    workspace_ref: null,
    state: 'starting',
    usage: totals,
    error_class: null,
    created_at: at,
    ended_at: null,
  }
  const bot = {
    id: 'bot_demo',
    crew_id: 'crew_demo',
    role: 'agent',
    name: 'Fixture agent',
    mission: 'Compare fixtures',
    backend: 'fixture',
    model: 'fixture-model',
    permission_profile: { tools: ['web_fetch', 'artifact_write'] },
    volume_ref: 'volume_demo',
    status: 'active',
    created_by: 'owner_demo',
    created_at: at,
    updated_at: at,
  }
  const payloads: [string, Record<string, unknown>, 'crew' | 'task' | 'run'][] = [
    [
      'crew.created',
      {
        crew: {
          id: 'crew_demo',
          crew_id: 'crew_demo',
          name: 'Fixture crew',
          owner: 'owner_demo',
          concurrency_cap: 1,
          status: 'active',
          created_at: at,
        },
      },
      'crew',
    ],
    ['bot.created', { bot }, 'crew'],
    ['bot.updated', { bot: { ...bot, mission: 'Updated fixture mission' } }, 'crew'],
    ['bot.paused', { bot: { ...bot, status: 'paused' } }, 'crew'],
    ['bot.retired', { bot: { ...bot, status: 'retired' } }, 'crew'],
    ['task.created', { task }, 'task'],
    ['task.state_changed', { from: 'queued', task: { ...task, state: 'running' } }, 'task'],
    ['run.created', { run }, 'run'],
    ['run.sandbox_assigned', { run: { ...run, sandbox_ref: 'sandbox_demo', workspace_ref: 'workspace_demo' } }, 'run'],
    ['run.started', { run: { ...run, state: 'running', session_ref: session } }, 'run'],
    ['run.suspended', { run: { ...run, state: 'suspended' } }, 'run'],
    ['run.lost', { run: { ...run, state: 'ended', ended_at: at, error_class: 'process_lost' } }, 'run'],
    ['run.output', { text: 'Fixture output' }, 'run'],
    ['run.usage', { turn_id: 'turn_demo', delta: totals, run: { ...run, state: 'running' } }, 'run'],
    [
      'run.ended',
      {
        run: { ...run, state: 'ended', ended_at: at },
        end: { kind: 'completed', result: { summary: 'Fixture complete', artifact_ids: ['art_demo'] } },
      },
      'run',
    ],
    [
      'run.ended',
      {
        run: { ...run, state: 'ended', ended_at: at, error_class: 'provider_error' },
        end: { kind: 'failed', error_class: 'provider_error', retry_at: null },
      },
      'run',
    ],
    ['run.tool_called', { call_id: 'call_demo', tool: 'web_fetch', outward: false, received_at: at }, 'run'],
    [
      'run.tool_returned',
      {
        call_id: 'call_demo',
        ok: true,
        effect: 'none',
        forwarded_at: at,
        returned_at: at,
        result_artifact_id: null,
        error_class: null,
      },
      'run',
    ],
    [
      'run.model_called',
      { request_id: 'req_demo', capability: 'chat', model: 'fixture-model', received_at: at },
      'run',
    ],
    [
      'run.model_returned',
      {
        request_id: 'req_demo',
        usage: {
          id: 'call_demo',
          crew_id: 'crew_demo',
          run_id: 'run_demo',
          started_at: at,
          ended_at: at,
          capability: 'chat',
          provider: 'anthropic',
          model: 'fixture-model',
          status: 200,
          input_tokens: 16,
          output_tokens: 6,
          cache_read_tokens: 8,
          cache_write_tokens: 0,
          cost_usd: null,
          cache_hit: false,
          offered_tools: ['web_fetch'],
        },
      },
      'run',
    ],
    [
      'artifact.stored',
      {
        artifact: {
          id: 'art_demo',
          crew_id: 'crew_demo',
          task_id: 'task_demo',
          run_id: 'run_demo',
          name: 'comparison.md',
          media_type: 'text/markdown',
          size: 12,
          sha256: 'a'.repeat(64),
          storage_ref: 'aa/' + 'a'.repeat(64),
          trust: 'own',
          created_at: at,
        },
      },
      'run',
    ],
  ]
  for (const [type, payload, scope] of payloads) {
    const value = {
      ...envelope,
      type,
      payload,
      task_id: scope === 'crew' ? null : 'task_demo',
      run_id: scope === 'run' ? 'run_demo' : null,
    }
    check(`${type} payload accepted`, () => assert.ok(accepts('event', value)))
    check(`${type} rejects unrelated payload field`, () => {
      assert.equal(accepts('event', { ...value, payload: { ...payload, raw_headers: {} } }), false)
    })
  }
  check('started event refuses starting row', () => {
    assert.equal(accepts('event', { ...envelope, run_id: 'run_demo', type: 'run.started', payload: { run } }), false)
  })
  check('ended event requires end time', () => {
    assert.equal(
      accepts('event', {
        ...envelope,
        run_id: 'run_demo',
        type: 'run.ended',
        payload: {
          run: { ...run, state: 'ended' },
          end: { kind: 'failed', error_class: 'provider_error', retry_at: null },
        },
      }),
      false,
    )
  })
  check('tool return requires correlation', () => {
    assert.equal(
      accepts('event', { ...envelope, run_id: 'run_demo', type: 'run.tool_returned', payload: { ok: true } }),
      false,
    )
  })

  // Type-only conformance exercises the entire interface without launching a CLI.
  const capabilities: Capabilities = {
    resume: false,
    interrupt: false,
    approvals: 'none',
    usage: 'events',
    messages: false,
  }
  const backend: ExecutionBackend = {
    describe: () => capabilities,
    start: async (run: RunSpec) => ({ ...session, backend: run.backend }),
    send: async () => 'refused',
    interrupt: async () => {
      throw new Error('Unsupported fixture capability')
    },
    resume: async () => {
      throw new Error('Unsupported fixture capability')
    },
    stop: async () => {},
    events: async function* () {
      yield* events
    },
  }
  check('ExecutionBackend interface typechecked and capabilities explicit', () =>
    assert.deepEqual(backend.describe(), capabilities),
  )
  // Compile once, validate in memory; no poll, CLI, network or Docker on this path.
  for (const name of names) {
    const samples: number[] = []
    const value = examples.get(`${name}.valid.json`)
    for (let i = 0; i < 1000; i++) {
      const start = performance.now()
      assert.ok(accepts(name, value))
      samples.push(performance.now() - start)
    }
    samples.sort((a, b) => a - b)
    console.log(
      `TIMING ${name}_validation n=1000 p50_ms=${samples[499]!.toFixed(4)} p95_ms=${samples[949]!.toFixed(4)} p99_ms=${samples[989]!.toFixed(4)}`,
    )
  }
  console.log(`RESULT: ${failures ? 'FAIL' : 'PASS'}`)
  process.exitCode = failures ? 1 : 0
}

await main().catch(() => {
  console.log('FAIL contract setup: schema loading or compilation failed')
  console.log('RESULT: FAIL')
  process.exitCode = 1
})
