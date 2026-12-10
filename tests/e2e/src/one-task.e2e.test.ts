// The Phase 1 end-to-end scenario (docs/implementation/phase-1/14-end-to-end.md): one task created through the Crew
// API runs on the real Claude Code CLI in a real sandbox through both gateways, and each acceptance criterion of the
// plan is one test. AC2, the Console, is console.e2e.test.ts. Tests run in order and share the scenario's task.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import type { Event, ModelUsage, Task, TaskView } from '@crew/contracts'
import type { ModelCallRow } from '@crew/storage'
import { checkConsistency, TASK_START_JOB } from '@crew/task-service'
import { artifactContent, artifactName, scriptMarker } from '@crew/testkit'
import type { StandInRequest, UsageTotals } from '@crew/testkit'
import { probeTargets, runProbe } from './probe.ts'
import { comparisonTask, crewSandboxes, MODE, REPO_ROOT, skipWithoutDocker, startStack, until } from './stack.ts'
import type { Stack } from './stack.ts'

const skip = skipWithoutDocker('one-task.e2e.test.ts')
const standIn = MODE === 'stand-in'
const TASK_TIMEOUT_MS = standIn ? 300_000 : 900_000
const IDEMPOTENCY_KEY = 'e2e-one-task'
/** The Tool Gateway's tools as Claude Code names them; any other offered tool is a CLI built-in. */
const CREW_TOOLS = ['mcp__crew__artifact_write', 'mcp__crew__web_fetch']

interface LatencyTargets {
  targets: Record<'handoff_ms' | 'tool_overhead_ms' | 'model_gateway_overhead_ms', { p95: number; max: number }>
}
const latency = JSON.parse(readFileSync(join(REPO_ROOT, 'latency-targets.json'), 'utf8')) as LatencyTargets

type Usage = Omit<ModelUsage, 'model' | 'cache_write_tokens'> & { cache_write_tokens: number }
type UsageRow = Pick<ModelUsage, 'input_tokens' | 'output_tokens' | 'cache_read_tokens' | 'cache_write_tokens'>

/** Usage summed per model, without models that add up to nothing (such as count_tokens calls). */
function usageByModel(entries: { model: string | null; usage: UsageRow }[]): Record<string, Usage> {
  const sums: Record<string, Usage> = {}
  for (const { model, usage } of entries) {
    const sum = (sums[model ?? '(none)'] ??= {
      input_tokens: 0,
      output_tokens: 0,
      cache_read_tokens: 0,
      cache_write_tokens: 0,
    })
    sum.input_tokens += usage.input_tokens
    sum.output_tokens += usage.output_tokens
    sum.cache_read_tokens += usage.cache_read_tokens
    sum.cache_write_tokens += usage.cache_write_tokens ?? 0
  }
  return Object.fromEntries(Object.entries(sums).filter(([, s]) => Object.values(s).some((n) => n !== 0)))
}

function eventsOf<T extends Event['type']>(view: TaskView, type: T): Extract<Event, { type: T }>[] {
  return view.events.filter((e): e is Extract<Event, { type: T }> => e.type === type)
}

describe.skipIf(skip)(`one task end to end (${MODE} model)`, () => {
  let stack: Stack
  let first: { status: number; task: Task }
  let repeatWhileRunning: { status: number; task: Task }
  let done: TaskView
  let runId: string
  /** Snapshots of the stand-in model taken when the scenario's run was over, before the failure task. */
  let standInUsage: UsageTotals | undefined
  let standInRequests: StandInRequest[] = []
  const ownRunIds = new Set<string>()

  beforeAll(async () => {
    stack = await startStack('one-task')
    const body = comparisonTask(stack.site)
    first = await stack.postTask(body, IDEMPOTENCY_KEY)
    repeatWhileRunning = await stack.postTask(body, IDEMPOTENCY_KEY)
    done = await stack.waitForTerminal(first.task.id, TASK_TIMEOUT_MS)
    const run = done.runs[0]
    if (run === undefined) throw new Error(`the task ended ${done.task.state} without a run; see ${stack.logPath}`)
    runId = run.id
    ownRunIds.add(runId)
    // The sandbox is removed after the task's terminal event; no model request can come after that.
    await until(
      async () => !(await crewSandboxes(true)).some((s) => s.run_id === runId),
      60_000,
      'the run sandbox to be removed',
    )
    standInUsage = stack.model?.usageTotals()
    standInRequests = stack.model?.requests() ?? []
  })

  afterAll(async () => {
    await stack?.close()
  }, 300_000)

  const diagnostics = () =>
    `outcome ${done.task.outcome}; events ${JSON.stringify(done.events.map((e) => e.type))}; ` +
    `model problems ${JSON.stringify(stack.model?.problems() ?? [])}; server log ${stack.logPath}`

  test('AC1: the task is completed with a readable comparison.md and a result', async () => {
    expect(first.status).toBe(201)
    expect(done.task.state, diagnostics()).toBe('completed')
    expect(done.task.result?.summary, diagnostics()).toBeTruthy()
    const artifact = done.artifacts.find((a) => a.name === artifactName)
    expect(artifact, diagnostics()).toBeDefined()
    expect(done.task.result?.artifact_ids).toContain(artifact!.id)
    const content = await fetch(`${stack.api}/artifacts/${artifact!.id}/content`)
    expect(content.status).toBe(200)
    const text = await content.text()
    if (standIn) {
      expect(text).toBe(artifactContent)
      expect(stack.model!.problems()).toEqual([])
    } else {
      expect(text.trim().length).toBeGreaterThan(0)
    }
  })

  test('AC3: the consistency check reports no violation', () => {
    const store = stack.openStore()
    try {
      expect(checkConsistency(store).violations).toEqual([])
    } finally {
      store.close()
    }
  })

  test("AC4: the run's usage from run.usage events equals the sum of its model_calls rows, field by field", () => {
    const fromEvents = usageByModel(
      eventsOf(done, 'run.usage')
        .filter((e) => e.run_id === runId)
        .flatMap((e) => e.payload.delta.models.map((m) => ({ model: m.model, usage: m }))),
    )
    const store = stack.openStore()
    let rows: ModelCallRow[]
    try {
      rows = store.read((r) => r.modelCalls.forRun(runId))
    } finally {
      store.close()
    }
    expect(rows.length).toBeGreaterThan(0)
    const fromCalls = usageByModel(rows.map((row) => ({ model: row.model, usage: row })))
    expect(Object.keys(fromEvents).length).toBeGreaterThan(0)
    expect(fromEvents).toEqual(fromCalls)

    if (standIn) {
      const total = Object.values(fromCalls).reduce(
        (sum, u) => ({
          input: sum.input + u.input_tokens,
          output: sum.output + u.output_tokens,
          cacheRead: sum.cacheRead + u.cache_read_tokens,
          cacheWrite: sum.cacheWrite + u.cache_write_tokens,
        }),
        { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      )
      expect(total).toEqual(standInUsage)
    }
  })

  test('AC5: a sandbox reaches only the two gateways, and every model request offered only the Tool Gateway tools', async () => {
    const { reach, blocked } = await probeTargets(stack)
    const { runId: probeRunId, results } = await runProbe(stack, [...reach, ...blocked])
    ownRunIds.add(probeRunId)
    const byName = Object.fromEntries(results.map((r) => [r.name, r]))
    expect(byName['model-gateway']).toEqual({ name: 'model-gateway', tcp: true, http: 401, dns: null })
    expect(byName['sandbox-gateway']?.tcp).toBe(true)
    expect(byName['sandbox-gateway']?.http).toEqual(expect.any(Number))
    expect(Object.fromEntries(blocked.map((t) => [t.name, byName[t.name]]))).toEqual(
      Object.fromEntries(
        blocked.map((t) => [t.name, { name: t.name, tcp: false, http: null, dns: t.dns ? false : null }]),
      ),
    )

    const store = stack.openStore()
    let rows: ModelCallRow[]
    try {
      rows = store.read((r) => r.modelCalls.forRun(runId))
    } finally {
      store.close()
    }
    const offered = rows.map((row) => [...row.offered_tools].sort())
    for (const tools of offered) expect(CREW_TOOLS).toEqual(expect.arrayContaining(tools))
    expect(offered).toContainEqual(CREW_TOOLS)
    if (standIn) {
      const requests = standInRequests.map((r) => [...r.offeredTools].sort())
      for (const tools of requests) expect(CREW_TOOLS).toEqual(expect.arrayContaining(tools))
      expect(requests).toContainEqual(CREW_TOOLS)
    }
  })

  test('AC6: every tool call has a run.tool_called and a run.tool_returned event', () => {
    const called = eventsOf(done, 'run.tool_called').filter((e) => e.run_id === runId)
    const returned = eventsOf(done, 'run.tool_returned').filter((e) => e.run_id === runId)
    expect(called.length).toBeGreaterThan(0)
    expect(returned.map((e) => e.payload.call_id).sort()).toEqual(called.map((e) => e.payload.call_id).sort())
    expect(new Set(called.map((e) => e.payload.call_id)).size).toBe(called.length)
    if (standIn) {
      expect(called.map((e) => e.payload.tool)).toEqual(['web.fetch', 'artifact.write'])
      expect(returned.every((e) => e.payload.ok)).toBe(true)
    }
  })

  test('AC7: handoff_ms and every tool overhead_ms are within latency-targets.json', () => {
    const { handoff_ms, tool_calls } = done.measures
    expect(handoff_ms).not.toBeNull()
    expect(handoff_ms!).toBeGreaterThanOrEqual(0)
    expect(handoff_ms!).toBeLessThanOrEqual(latency.targets.handoff_ms.max)
    expect(tool_calls.length).toBeGreaterThan(0)
    for (const call of tool_calls) {
      expect(call.overhead_ms, `${call.tool} ${call.call_id}`).toBeLessThanOrEqual(latency.targets.tool_overhead_ms.max)
    }
  })

  test('Idempotency: the same POST returns the same task and starts no second run', async () => {
    expect(repeatWhileRunning.status).toBe(200)
    expect(repeatWhileRunning.task.id).toBe(first.task.id)
    const again = await stack.postTask(comparisonTask(stack.site), IDEMPOTENCY_KEY)
    expect(again.status).toBe(200)
    expect(again.task.id).toBe(first.task.id)
    const view = await stack.getTask(first.task.id)
    expect(view.runs.map((r) => r.id)).toEqual([runId])
    expect(eventsOf(view, 'task.created')).toHaveLength(1)
    expect(eventsOf(view, 'run.created')).toHaveLength(1)
    const store = stack.openStore()
    try {
      const starts = store.read((r) => r.jobs.list()).filter((job) => job.kind === TASK_START_JOB)
      const forTask = starts.filter((job) => {
        const payload = job.payload
        return (
          typeof payload === 'object' && payload !== null && 'task_id' in payload && payload.task_id === first.task.id
        )
      })
      expect(forTask).toEqual([])
    } finally {
      store.close()
    }
  })

  // The stand-in model plays fail-provider-error for a prompt with its marker; the vendor cannot be made to fail.
  test.skipIf(!standIn)(
    'Failure path: a provider error fails the task with provider_error, and stays consistent',
    async () => {
      const created = await stack.postTask(
        comparisonTask(stack.site, scriptMarker('fail-provider-error')),
        'e2e-failure-path',
      )
      expect(created.status).toBe(201)
      const failed = await stack.waitForTerminal(created.task.id, TASK_TIMEOUT_MS)
      for (const run of failed.runs) ownRunIds.add(run.id)
      expect(failed.task.state, JSON.stringify(failed.events.map((e) => e.type))).toBe('failed')
      expect(failed.task.outcome).toBe('provider_error')
      await until(
        async () => !(await crewSandboxes(true)).some((s) => failed.runs.some((r) => r.id === s.run_id)),
        60_000,
        'the failed run sandbox to be removed',
      )
      const store = stack.openStore()
      try {
        expect(checkConsistency(store).violations).toEqual([])
      } finally {
        store.close()
      }
    },
  )

  test("Clean up: no sandbox with this Crew's label is left", async () => {
    await until(
      async () => {
        const left = await crewSandboxes(true)
        return left.every((s) => !ownRunIds.has(s.run_id)) && (await crewSandboxes(false)).length === 0
      },
      60_000,
      'every sandbox of this Crew to be gone',
    ).catch(async (error: unknown) => {
      throw new Error(`${String(error)}: ${JSON.stringify(await crewSandboxes(true))}`)
    })
  })
})
