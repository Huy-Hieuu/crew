import { readFileSync, readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { Validator } from './validate.ts'
import { validateEvent, validateNewTask, validateRun, validateRunEventReport, validateTask } from './validate.ts'

const examplesDir = new URL('../../../docs/contracts/examples/', import.meta.url)
const validators: Record<string, Validator<unknown>> = {
  task: validateTask,
  event: validateEvent,
  'run-event-report': validateRunEventReport,
}

function example(file: string): Record<string, unknown> {
  return JSON.parse(readFileSync(new URL(file, examplesDir), 'utf8')) as Record<string, unknown>
}

const files = readdirSync(examplesDir).filter((file) => file.endsWith('.json'))

describe('contract examples', () => {
  it('covers one valid and one invalid example per draft schema', () => {
    expect(files.sort()).toEqual(
      Object.keys(validators)
        .flatMap((name) => [`${name}.invalid.json`, `${name}.valid.json`])
        .sort(),
    )
  })

  for (const file of files) {
    const [name, expected] = file.split('.') as [string, 'valid' | 'invalid']
    it(`${file} is ${expected}`, () => {
      const validate = validators[name]
      if (!validate) throw new Error(`no validator for ${file}`)
      const result = validate(example(file))
      expect(result.ok, result.ok ? '' : result.errors.join('\n')).toBe(expected === 'valid')
      if (!result.ok) expect(result.errors.length).toBeGreaterThan(0)
    })
  }
})

describe('task state', () => {
  it('refuses a state outside design 5.2 with a readable message', () => {
    const result = validateTask({ ...example('task.valid.json'), state: 'paused' })
    expect(result.ok).toBe(false)
    if (!result.ok)
      expect(result.errors).toContain(
        '/state must be equal to one of the allowed values: queued, running, waiting, completed, failed, canceled, rejected',
      )
  })

  it('requires a typed outcome on a failed task and a wait reason on a waiting task', () => {
    expect(validateTask({ ...example('task.valid.json'), state: 'failed' }).ok).toBe(false)
    expect(validateTask({ ...example('task.valid.json'), state: 'failed', outcome: 'stalled' }).ok).toBe(true)
    expect(validateTask({ ...example('task.valid.json'), state: 'waiting', waiting_on: 'timer' }).ok).toBe(true)
  })

  it('accepts the stored-row timestamps and trace id', () => {
    const row = {
      ...example('task.valid.json'),
      trace_id: 'task_demo',
      created_at: '2026-12-09T00:00:00.000Z',
      updated_at: '2026-12-09T00:00:00.000Z',
    }
    expect(validateTask(row).ok).toBe(true)
  })
})

describe('new task body', () => {
  const body = {
    assignee_bot_id: 'bot_demo',
    title: 'Write a comparison',
    intent: 'Compare the fixture pages.',
    spec: 'Use only the supplied fixture pages.',
    inputs: [],
    done_when: [{ check: 'artifact_exists', name: 'comparison.md' }],
    authority: { tools: ['web_fetch'], token_cap: 10000, may_delegate: false },
  }

  it('accepts what the owner sends and refuses server-owned fields', () => {
    expect(validateNewTask(body).ok).toBe(true)
    const result = validateNewTask({ ...body, state: 'completed' })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.errors).toContain('/ has unknown property "state"')
  })
})

describe('error classes', () => {
  it('accepts sandbox_failed on a run and refuses an unknown class', () => {
    const run = {
      id: 'run_demo',
      crew_id: 'crew_demo',
      task_id: 'task_demo',
      attempt: 1,
      incarnation: 'inc_demo',
      backend: 'claude-code',
      session_ref: null,
      sandbox_ref: null,
      workspace_ref: null,
      state: 'ended',
      usage: { tokens: 0, models: [], cost: null },
      error_class: 'sandbox_failed',
      created_at: '2026-12-09T00:00:00.000Z',
      ended_at: '2026-12-09T00:00:01.000Z',
    }
    expect(validateRun(run).ok).toBe(true)
    expect(validateRun({ ...run, error_class: 'docker_down' }).ok).toBe(false)
  })
})
