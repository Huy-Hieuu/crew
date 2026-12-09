// The run.finish handler: settle the task from its ended run, stop the sandbox, delete the run files, fill the slot.
// Every step is safe to repeat, so a retry after a crash at any step reaches the same end state.
import { isTerminal } from '@crew/contracts'
import type { Result, SandboxRef } from '@crew/contracts'
import type { JobHandler } from '@crew/durable-runner'
import { JOB_MAX_ATTEMPTS, TASK_START_JOB } from '@crew/task-service'
import type { Actor } from '@crew/task-service'
import { outcomeFor } from './outcome.ts'
import { deleteRunFiles } from './run-files.ts'
import type { SupervisorDeps } from './supervisor.ts'

const SUPERVISOR: Actor = { kind: 'supervisor', ref: null }

export function finishRunHandler(deps: SupervisorDeps): JobHandler {
  const { tasks, sandboxes, config } = deps
  const now = deps.now ?? Date.now
  return async (job) => {
    const { run_id: runId } = job.payload as { run_id: string }
    // 1.
    const run = tasks.getRun(runId)
    if (run === null) throw new Error(`supervisor: no run ${runId}`)
    if (run.state !== 'ended') throw new Error(`supervisor: run ${runId} has not ended`)
    const view = tasks.getTask(run.task_id)
    if (view === null) throw new Error(`supervisor: no task ${run.task_id} for run ${runId}`)

    // 2. A run can end before it reported started; the lifecycle reaches completed and failed only from running.
    let task = view.task
    if (!isTerminal(task.state)) {
      const end = view.events.find((e) => e.type === 'run.ended' && e.run_id === runId)
      if (end?.type !== 'run.ended') throw new Error(`supervisor: run ${runId} has no run.ended event`)
      if (task.state === 'queued') task = tasks.transitionTask(task.id, 'running', {}, SUPERVISOR)
      if (end.payload.end.kind === 'completed') {
        const reported = end.payload.end.result
        const own = view.artifacts.map((a) => a.id)
        const result: Result = {
          summary: reported.summary,
          artifact_ids: [...new Set([...reported.artifact_ids, ...own])],
        }
        tasks.transitionTask(task.id, 'completed', { result }, SUPERVISOR)
      } else {
        tasks.transitionTask(task.id, 'failed', { outcome: outcomeFor(end.payload.end.error_class) }, SUPERVISOR)
      }
    }

    // 3. Every sandbox of the run, recorded or not; stopping one that is already gone is a no-op for the provider.
    const bot_id = task.assignee_bot_id
    const refs: SandboxRef[] = (await sandboxes.list(config.crewId)).filter((s) => s.run_id === runId)
    if (run.sandbox_ref !== null && !refs.some((s) => s.id === run.sandbox_ref)) {
      refs.push({ id: run.sandbox_ref, crew_id: config.crewId, bot_id, run_id: runId })
    }
    for (const ref of refs) await sandboxes.stop(ref)

    // 4.
    deleteRunFiles(config.home, config.crewId, runId)

    // 5. Fill each free slot with the oldest queued task that has no run yet.
    const active = tasks.activeRuns()
    const free = config.concurrencyCap - active.length
    if (free <= 0) return
    const busy = new Set(active.map((r) => r.task_id))
    const next = tasks
      .listQueuedTasks(free + busy.size)
      .filter((t) => !busy.has(t.id))
      .slice(0, free)
    if (next.length === 0) return
    const at = now()
    deps.store.transact((tx) => {
      for (const t of next) {
        tx.jobs.enqueue({
          kind: TASK_START_JOB,
          payload: { task_id: t.id },
          run_at: at,
          max_attempts: JOB_MAX_ATTEMPTS,
          dedupe_key: `${TASK_START_JOB}:${t.id}`,
        })
      }
    })
  }
}
