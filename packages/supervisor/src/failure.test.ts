import { describe, expect, it } from 'vitest'
import type { ErrorClass, Outcome } from '@crew/contracts'
import { checkConsistency } from '@crew/task-service'
import { drained, harnesses, report, runFilesExist, started, until } from './test-support.ts'

const open = harnesses()

const EXPECTED: Record<ErrorClass, Outcome> = {
  plan_limit: 'expired',
  login_expired: 'expired',
  provider_error: 'provider_error',
  rate_limit: 'provider_error',
  malformed_request: 'provider_error',
  interrupted: 'interrupted',
  process_lost: 'stalled',
  permission_denied: 'denied',
  budget_exceeded: 'budget',
  checks_failed: 'checks_failed',
  unsupported_capability: 'provider_error',
  protocol_error: 'provider_error',
  sandbox_failed: 'provider_error',
  unknown: 'stalled',
}

describe('failure', () => {
  it('fails the task with the mapped outcome for each reported error class', async () => {
    const classes = Object.keys(EXPECTED) as ErrorClass[]
    const h = open({ cap: classes.length })
    const pending = [...classes]
    const classOfTask = new Map<string, ErrorClass>()
    h.provider.onStart = (ref) => {
      const errorClass = pending.shift()!
      const taskId = h.tasks.getRun(ref.run_id)!.task_id
      classOfTask.set(taskId, errorClass)
      setTimeout(() => {
        // One run ends before it reports started, as a process that dies on launch would.
        const events = errorClass === 'process_lost' ? [] : [started(ref.run_id)]
        report(h.tasks, ref.run_id, [
          ...events,
          { local_seq: 2, event: { type: 'failed', error_class: errorClass, retry_at: null } },
        ])
      }, 0)
    }
    const ids = classes.map(() => h.createTask())
    await until(() => ids.every((id) => h.tasks.getTask(id)!.task.state === 'failed'))
    await drained(h.store)

    for (const id of ids) {
      const view = h.tasks.getTask(id)!
      expect(view.task.outcome).toBe(EXPECTED[classOfTask.get(id)!])
      expect(runFilesExist(h, view.runs[0]!.id)).toBe(false)
    }
    expect(classOfTask.size).toBe(classes.length)
    expect(h.provider.running()).toEqual([])
    expect(checkConsistency(h.store)).toEqual({ ok: true, violations: [] })
  })

  it('ends the run and fails the task with provider_error when the sandbox cannot start', async () => {
    const h = open()
    h.provider.failStart = true
    const id = h.createTask()
    await until(() => h.tasks.getTask(id)!.task.state === 'failed')
    await drained(h.store)

    const view = h.tasks.getTask(id)!
    expect(view.task.outcome).toBe('provider_error')
    expect(view.runs).toHaveLength(1)
    expect(view.runs[0]).toMatchObject({ state: 'ended', error_class: 'sandbox_failed', sandbox_ref: null })
    expect(h.provider.sandboxes.size).toBe(0)
    expect(runFilesExist(h, view.runs[0]!.id)).toBe(false)
    expect(checkConsistency(h.store)).toEqual({ ok: true, violations: [] })
  })
})
