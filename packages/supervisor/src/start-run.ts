// The task.start handler: create the run, write its files, ensure the bot's volume and start the sandbox.
// Steps up to the run's creation are synchronous, so two handlers in one process never both pass the concurrency cap.
import type { RunSpec, SandboxRef } from '@crew/contracts'
import type { JobHandler } from '@crew/durable-runner'
import type { Actor } from '@crew/task-service'
import { writeRunFiles } from './run-files.ts'
import type { SupervisorDeps } from './supervisor.ts'

const SUPERVISOR: Actor = { kind: 'supervisor', ref: null }
const DEFAULT_MAX_TURNS = 12

export function startRunHandler(deps: SupervisorDeps): JobHandler {
  const { tasks, sandboxes, config } = deps
  const now = deps.now ?? Date.now
  return async (job) => {
    const { task_id: taskId } = job.payload as { task_id: string }
    // 1. A task that is not queued means this job is a repeat.
    const view = tasks.getTask(taskId)
    if (view === null || view.task.state !== 'queued') return
    // Phase 1 gives a task one run: an ended run belongs to run.finish, which settles the task.
    if (view.runs.some((r) => r.state === 'ended')) return
    const bot = deps.store.read((r) => r.bots.get(view.task.assignee_bot_id))
    if (bot === null) throw new Error(`supervisor: no bot ${view.task.assignee_bot_id} for task ${taskId}`)

    // 2. A live run with a sandbox is already started; one without is a crash after its creation.
    let run = view.runs.find((r) => r.state !== 'ended')
    const resumed = run !== undefined
    if (run !== undefined && run.sandbox_ref !== null) return
    if (run === undefined) {
      // 3. A full Crew waits; run.finish starts the oldest queued task when a slot frees.
      if (tasks.activeRuns().length >= config.concurrencyCap) return
      // 4.
      run = tasks.createRun(taskId, bot.backend)
    }
    const runId = run.id

    const volume = await sandboxes.ensureVolume(bot.id)
    const spec: RunSpec = {
      crew_id: config.crewId,
      bot_id: bot.id,
      task_id: taskId,
      run_id: runId,
      attempt: run.attempt,
      incarnation: run.incarnation,
      backend: bot.backend,
      model: bot.model,
      brief: {
        title: view.task.title,
        intent: view.task.intent,
        spec: view.task.spec,
        inputs: view.task.inputs,
        done_when: view.task.done_when,
        authority: view.task.authority,
      },
      volume_ref: volume.name,
      workspace_path: '/bot/workspace',
      model_gateway_url: config.sandboxUrls.model,
      tool_gateway_url: config.sandboxUrls.sandbox,
      max_turns: config.maxTurns ?? DEFAULT_MAX_TURNS,
      resume_session: null,
    }
    // 5.
    const runFilesDir = writeRunFiles({
      home: config.home,
      spec,
      tokenSecret: config.tokenSecret,
      exp: now() + config.runTokenTtlMs,
      backendEnv: config.backendEnv,
    })

    // 6. Never start a sandbox for a run that ended meanwhile, nor a second one for a run that has one.
    const current = tasks.getRun(runId)
    if (current === null || current.state === 'ended') return
    let ref: SandboxRef | undefined
    if (resumed) {
      // A crash between the sandbox's start and its record leaves a sandbox the run does not name yet.
      ref = (await sandboxes.list(config.crewId)).find((s) => s.run_id === runId)
    }
    if (ref === undefined) {
      try {
        ref = await sandboxes.start({
          crew_id: config.crewId,
          bot_id: bot.id,
          run_id: runId,
          image: config.image,
          volume,
          run_files_dir: runFilesDir,
          network: 'gateways',
          mount_login: true,
        })
      } catch {
        // 7. run.finish fails the task with the outcome of sandbox_failed and deletes the run files.
        tasks.endRun(runId, { errorClass: 'sandbox_failed' }, SUPERVISOR)
        return
      }
    }
    tasks.setRunSandbox(runId, ref.id)
  }
}
