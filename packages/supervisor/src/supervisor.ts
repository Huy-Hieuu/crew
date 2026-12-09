// The Supervisor, first form (design 4.2, core part 3): two Durable Runner job handlers and nothing else.
// task.start starts a run the moment a task is queued; run.finish settles the task the moment its run ends.
import type { SandboxProvider } from '@crew/contracts'
import type { Backoff, DurableRunner } from '@crew/durable-runner'
import type { CrewStore } from '@crew/storage'
import { RUN_FINISH_JOB, TASK_START_JOB } from '@crew/task-service'
import type { TaskService } from '@crew/task-service'
import { finishRunHandler } from './finish-run.ts'
import { startRunHandler } from './start-run.ts'

export interface SupervisorConfig {
  crewId: string
  /** Run files go under <home>/crews/<crew_id>/runs/<run_id>/. */
  home: string
  /** For example 'crew/agent-runner:dev'. */
  image: string
  tokenSecret: Uint8Array
  /** Phase 1: longer than the longest run; renewal comes in Phase 2. */
  runTokenTtlMs: number
  /** The gateway listeners as seen from inside the sandbox. */
  sandboxUrls: { model: string; sandbox: string }
  /** From the Crew row. */
  concurrencyCap: number
  /** RunSpec.max_turns; 12 when unset. */
  maxTurns?: number
  /** Non-secret backend settings written as backend-env.json, for tests with the stand-in model. */
  backendEnv?: Record<string, string>
}

export interface SupervisorDeps {
  runner: DurableRunner
  tasks: TaskService
  /** Read-only use: the bot row of a task's assignee, which the Task Service has no read for. */
  store: CrewStore
  sandboxes: SandboxProvider
  config: SupervisorConfig
  now?: () => number
  /** Retry backoff of both jobs; the Durable Runner's default when unset. */
  backoff?: Backoff
}

export function registerSupervisor(deps: SupervisorDeps): void {
  const opts = deps.backoff === undefined ? undefined : { backoff: deps.backoff }
  deps.runner.register(TASK_START_JOB, startRunHandler(deps), opts)
  deps.runner.register(RUN_FINISH_JOB, finishRunHandler(deps), opts)
}
