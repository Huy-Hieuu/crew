import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CREW_ID, fixtures, newTask, OWNER, setup } from './test-fixtures.ts'

const fixture = fixtures()

describe('storeArtifact', () => {
  it('stores the file, the row and the artifact.stored event', () => {
    const { svc, home } = fixture()
    setup(svc)
    const task = svc.createTask(newTask(), OWNER, 'idem-1')
    const run = svc.createRun(task.id, 'claude-code')
    const bytes = new TextEncoder().encode('# Summary\n')
    const input = {
      taskId: task.id,
      runId: run.id,
      name: 'summary.md',
      mediaType: 'text/markdown',
      bytes,
      trust: 'own' as const,
    }
    const artifact = svc.storeArtifact(input)

    const sha = createHash('sha256').update(bytes).digest('hex')
    expect(artifact).toMatchObject({
      task_id: task.id,
      run_id: run.id,
      name: 'summary.md',
      size: bytes.byteLength,
      sha256: sha,
    })
    const file = join(home, 'crews', CREW_ID, artifact.storage_ref)
    expect(existsSync(file)).toBe(true)
    expect(readFileSync(file)).toEqual(Buffer.from(bytes))
    const view = svc.getTask(task.id)!
    expect(view.artifacts).toEqual([artifact])
    expect(view.events.filter((e) => e.type === 'artifact.stored').map((e) => e.payload)).toEqual([{ artifact }])

    expect(svc.storeArtifact(input)).toEqual(artifact)
    expect(svc.getTask(task.id)!.events).toHaveLength(view.events.length)
    expect(() => svc.storeArtifact({ ...input, bytes: new TextEncoder().encode('other') })).toThrow(
      /different artifact/,
    )
  })
})
