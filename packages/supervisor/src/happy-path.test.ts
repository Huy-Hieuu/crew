import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { verifyRunToken } from '@crew/run-token'
import { checkConsistency } from '@crew/task-service'
import { completeRun, CREW_ID, drained, harnesses, runFilesExist, SECRET, until } from './test-support.ts'

const open = harnesses()

describe('happy path', () => {
  it('runs a created task in one sandbox and completes it with its result and artifacts', async () => {
    const h = open()
    let artifactId = ''
    let backendEnv: unknown = null
    const tokens: Record<string, string> = {}
    h.provider.onStart = (ref, call) => {
      backendEnv = JSON.parse(readFileSync(join(call.spec.run_files_dir, 'backend-env.json'), 'utf8'))
      for (const f of ['run-token', 'model-token']) tokens[f] = readFileSync(join(call.spec.run_files_dir, f), 'utf8')
      setTimeout(() => (artifactId = completeRun(h.tasks, ref.run_id)), 0)
    }
    const taskId = h.createTask()
    await until(() => h.tasks.getTask(taskId)!.task.state === 'completed')
    await drained(h.store)

    const view = h.tasks.getTask(taskId)!
    expect(view.runs).toHaveLength(1)
    const run = view.runs[0]!
    expect(h.provider.starts).toHaveLength(1)
    const call = h.provider.starts[0]!
    expect(call.spec).toEqual({
      crew_id: CREW_ID,
      bot_id: 'bot_1',
      run_id: run.id,
      image: 'crew/agent-runner:dev',
      volume: { crew_id: CREW_ID, bot_id: 'bot_1', name: 'crew-vol-bot_1' },
      run_files_dir: join(h.home, 'crews', CREW_ID, 'runs', run.id),
      network: 'gateways',
      mount_login: true,
    })
    expect(call.runSpec).toMatchObject({
      crew_id: CREW_ID,
      bot_id: 'bot_1',
      task_id: taskId,
      run_id: run.id,
      attempt: 1,
      incarnation: run.incarnation,
      backend: 'claude-code',
      model: 'claude-sonnet',
      brief: { title: 'Summarize', intent: 'Know the gist.' },
      volume_ref: 'crew-vol-bot_1',
      workspace_path: '/bot/workspace',
      model_gateway_url: 'http://model.gw:8401',
      tool_gateway_url: 'http://sandbox.gw:8402',
      max_turns: 12,
      resume_session: null,
    })
    expect(call.modes).toEqual({
      root: 0o700,
      dir: 0o755,
      files: { 'run-spec.json': 0o644, 'run-token': 0o644, 'model-token': 0o644 },
    })
    expect(backendEnv).toEqual({ ANTHROPIC_API_KEY: 'placeholder' })
    for (const aud of ['sandbox', 'model'] as const) {
      const v = verifyRunToken(SECRET, tokens[aud === 'sandbox' ? 'run-token' : 'model-token']!, {
        aud,
        now: Date.now(),
      })
      expect(v).toMatchObject({ ok: true, claims: { crew_id: CREW_ID, run_id: run.id, incarnation: run.incarnation } })
    }

    expect(view.task.result).toEqual({ summary: 'Done.', artifact_ids: [artifactId] })
    expect(run.sandbox_ref).toBe('sbx_1')
    expect(h.provider.stops.map((r) => r.id)).toEqual(['sbx_1'])
    expect(h.provider.running()).toEqual([])
    expect(runFilesExist(h, run.id)).toBe(false)
    expect(checkConsistency(h.store)).toEqual({ ok: true, violations: [] })
  })
})
