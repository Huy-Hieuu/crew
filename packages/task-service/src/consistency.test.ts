import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkConsistency } from './consistency.ts'
import type { ViolationKind } from './consistency.ts'
import { CREW_ID, fixtures, fullReport, newTask, OWNER, setup, SUPERVISOR } from './test-fixtures.ts'
import type { Fixture } from './test-fixtures.ts'

const fixture = fixtures()

// A full task as the Supervisor and the Agent Runner drive it, ending completed.
function scripted(): Fixture & { taskId: string; runId: string; storageRef: string } {
  const f = fixture()
  const { svc, store } = f
  setup(svc)
  const task = svc.createTask(newTask(), OWNER, 'idem-1')
  const run = svc.createRun(task.id, 'claude-code')
  store.transact((tx) => {
    const [job] = tx.jobs.claimDue(Date.now(), 'test', 1000, 1)
    tx.jobs.complete(job!.id, 'test')
  })
  svc.setRunSandbox(run.id, 'sandbox-1')
  const report = fullReport(run.incarnation)
  svc.acceptRunReport(run.id, { incarnation: run.incarnation, events: report.events.slice(0, 3) })
  svc.recordToolCall(run.id, {
    call_id: 'call_1',
    tool: 'web.fetch',
    args: {},
    decision: 'allow',
    received_at: 1,
    forwarded_at: 2,
  })
  svc.recordToolReturn(run.id, { call_id: 'call_1', ok: true, error: null, returned_at: 3, result_bytes: 5 })
  const artifact = svc.storeArtifact({
    taskId: task.id,
    runId: run.id,
    name: 'summary.md',
    mediaType: 'text/markdown',
    bytes: new TextEncoder().encode('# Summary\n'),
    trust: 'own',
  })
  svc.acceptRunReport(run.id, { incarnation: run.incarnation, events: report.events.slice(3) })
  svc.transitionTask(task.id, 'completed', { result: { summary: 'Done.', artifact_ids: [artifact.id] } }, SUPERVISOR)
  return { ...f, taskId: task.id, runId: run.id, storageRef: artifact.storage_ref }
}

function kinds(f: Fixture): ViolationKind[] {
  return checkConsistency(f.store).violations.map((v) => v.kind)
}

describe('checkConsistency', () => {
  it('reports no violation after a scripted full task', () => {
    const f = scripted()
    expect(checkConsistency(f.store)).toEqual({ ok: true, violations: [] })
  })

  it('reports a gap in event seq', () => {
    const f = scripted()
    f.db.exec(`DELETE FROM events WHERE type = 'run.output'`)
    expect(kinds(f)).toContain('seq_gap')
  })

  it('reports a task row that its events do not give', () => {
    const f = scripted()
    f.db.exec(`UPDATE tasks SET state = 'failed', outcome = 'stalled', result = NULL`)
    expect(kinds(f)).toContain('task_fold')
  })

  it('reports a run row whose state or usage its events do not give', () => {
    const f = scripted()
    f.db.exec(`UPDATE runs SET usage = '{"tokens":999,"models":[],"cost":null}'`)
    expect(kinds(f)).toContain('run_fold')
    const g = scripted()
    g.db.exec(`UPDATE runs SET state = 'running', ended_at = NULL`)
    expect(kinds(g)).toContain('run_fold')
  })

  it('reports an artifact without its event and an artifact whose file hash differs', () => {
    const f = scripted()
    f.db.exec(`DELETE FROM events WHERE type = 'artifact.stored'`)
    expect(kinds(f)).toContain('artifact_unrecorded')
    const g = scripted()
    writeFileSync(join(g.home, 'crews', CREW_ID, g.storageRef), 'tampered')
    expect(kinds(g)).toContain('artifact_file')
  })

  it('reports a terminal task made terminal twice', () => {
    const f = scripted()
    const last = f.db
      .prepare(`SELECT * FROM events WHERE type = 'task.state_changed' ORDER BY seq DESC LIMIT 1`)
      .get() as Record<string, string | number>
    f.db
      .prepare(
        `INSERT INTO events (crew_id, task_id, run_id, type, actor, payload, trace_id, idempotency_key, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        last.crew_id!,
        last.task_id!,
        null,
        last.type!,
        last.actor!,
        last.payload!,
        last.trace_id!,
        'forged',
        last.at!,
      )
    expect(kinds(f)).toEqual(['double_terminal'])
  })

  it('reports an unfinished task with no live owner', () => {
    const f = fixture()
    setup(f.svc)
    f.svc.createTask(newTask(), OWNER, 'idem-1')
    expect(kinds(f)).toEqual([])
    f.db.exec('DELETE FROM jobs')
    expect(kinds(f)).toEqual(['no_owner'])
  })
})
