import { describe, expect, it } from 'vitest'
import { validateNewTask, validateTask } from '@crew/contracts'
import type { ApiError, Task, TaskPage, TaskView } from '@crew/contracts'
import { newTask, testServers } from './test-support.ts'

const start = testServers()

describe('owner task routes', () => {
  it('creates a task, returns the first task for a repeated key, and reads and lists it', async () => {
    const t = await start()
    const first = await t.createTask(newTask(), 'key-1')
    expect(first.status).toBe(201)
    const task = (await first.json()) as Task
    expect(validateTask(task)).toMatchObject({ ok: true })
    expect(task).toMatchObject({ crew_id: 'crew_local', state: 'queued', idempotency_key: 'key-1' })

    const repeat = await t.createTask(newTask({ title: 'Something else' }), 'key-1')
    expect(repeat.status).toBe(200)
    expect(((await repeat.json()) as Task).id).toBe(task.id)

    const read = await t.api(`/tasks/${task.id}`)
    expect(read.status).toBe(200)
    const view = (await read.json()) as TaskView
    expect(view.task.id).toBe(task.id)
    expect(view.events[0]).toMatchObject({ type: 'task.created', task_id: task.id })
    expect(view.measures).toEqual({ handoff_ms: null, tool_calls: [] })

    const second = (await (await t.createTask(newTask(), 'key-2')).json()) as Task
    const all = (await (await t.api('/crews/crew_local/tasks')).json()) as TaskPage
    expect(all).toEqual({
      tasks: [expect.objectContaining({ id: second.id }), expect.objectContaining({ id: task.id })],
      next_cursor: null,
    })
    const page1 = (await (await t.api('/crews/crew_local/tasks?limit=1')).json()) as TaskPage
    expect(page1.tasks.map((x) => x.id)).toEqual([second.id])
    expect(page1.next_cursor).not.toBeNull()
    const page2 = (await (
      await t.api(`/crews/crew_local/tasks?limit=1&cursor=${encodeURIComponent(page1.next_cursor!)}`)
    ).json()) as TaskPage
    expect(page2).toEqual({ tasks: [expect.objectContaining({ id: task.id })], next_cursor: null })
  })

  it('answers 400 with the validator message for a body that fails the schema', async () => {
    const t = await start()
    const body: Record<string, unknown> = { ...newTask(), extra: true }
    delete body.title
    const checked = validateNewTask(body)
    expect(checked.ok).toBe(false)
    const res = await t.createTask(body)
    expect(res.status).toBe(400)
    expect((await res.json()) as ApiError).toEqual({
      error: { code: 'bad_request', message: checked.ok ? '' : checked.errors.join('; ') },
    })
    expect(((await (await t.api('/crews/crew_local/tasks')).json()) as TaskPage).tasks).toEqual([])
  })

  it('answers 400 without an Idempotency-Key and for a body that is not JSON', async () => {
    const t = await start()
    const noKey = await t.api('/crews/crew_local/tasks', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(newTask()),
    })
    expect(noKey.status).toBe(400)
    expect(((await noKey.json()) as ApiError).error.code).toBe('bad_request')
    const notJson = await t.api('/crews/crew_local/tasks', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'k' },
      body: '{',
    })
    expect(notJson.status).toBe(400)
  })

  it('answers 404 for an unknown Crew, task or artifact', async () => {
    const t = await start()
    const created = await t.api('/crews/crew_other/tasks', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'k' },
      body: JSON.stringify(newTask()),
    })
    expect(created.status).toBe(404)
    expect((await created.json()) as ApiError).toEqual({ error: { code: 'not_found', message: 'no crew crew_other' } })
    for (const path of [
      '/crews/crew_other/tasks',
      '/crews/crew_other/events',
      '/tasks/task_nope',
      '/artifacts/art_nope/content',
    ]) {
      const res = await t.api(path)
      expect(res.status, path).toBe(404)
      expect(((await res.json()) as ApiError).error.code).toBe('not_found')
    }
  })
})
