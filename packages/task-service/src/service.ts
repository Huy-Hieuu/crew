// The Task Service: the single write path for Crews, bots, tasks, runs, events and artifacts (design 4.2, core part 2).
// Every state change is one transaction that appends its event, updates its row and enqueues any follow-up job.
import { randomUUID } from 'node:crypto'
import { validateNewTask } from '@crew/contracts'
import type {
  Artifact,
  Bot,
  Crew,
  ErrorClass,
  Event,
  NewTask,
  Run,
  RunEventReport,
  Task,
  TaskMeasures,
  TaskState,
  TaskView,
} from '@crew/contracts'
import type { BotRow, CrewRow, CrewStore, TaskRow } from '@crew/storage'
import type { ReportResult } from './runs.ts'
import { acceptRunReport, createRun, endRun, setRunSandbox } from './runs.ts'
import {
  allTasks,
  appendEvent,
  applyTransition,
  artifactContract,
  eventContract,
  iso,
  JOB_MAX_ATTEMPTS,
  requireRun,
  requireTask,
  runContract,
  TASK_START_JOB,
  taskContract,
  TaskServiceError,
} from './shared.ts'
import type { Actor, Ctx, TransitionDetail } from './shared.ts'
import type { ToolCallRecord, ToolReturnRecord } from './tools.ts'
import { recordToolCall, recordToolReturn } from './tools.ts'
import { recordModelCall } from './model-calls.ts'
import type { ModelCallRecord } from './model-calls.ts'

/** What setup supplies for the Crew; its id must be the store's crew id. */
export interface NewCrew {
  id: string
  name: string
  owner: string
  concurrency_cap: number
}

export type NewBot = Omit<Bot, 'crew_id' | 'status' | 'created_at' | 'updated_at'>

/** A run that has not ended, with its last heartbeat for stall detection. */
export type ActiveRun = Run & { last_heartbeat_at: string | null }

export interface StoreArtifactInput {
  taskId: string
  runId: string
  name: string
  mediaType: string
  bytes: Uint8Array
  trust: Artifact['trust']
}

export interface TaskService {
  ensureCrew(input: NewCrew): Crew
  ensureBot(input: NewBot): Bot
  createTask(input: NewTask, actor: Actor, idempotencyKey: string): Task
  transitionTask(taskId: string, to: TaskState, detail: TransitionDetail, actor: Actor): Task
  createRun(taskId: string, backend: string): Run
  setRunSandbox(runId: string, sandboxRef: string): void
  endRun(runId: string, end: { errorClass: ErrorClass }, actor: Actor): void
  acceptRunReport(runId: string, report: RunEventReport): ReportResult
  recordToolCall(runId: string, call: ToolCallRecord): void
  recordToolReturn(runId: string, ret: ToolReturnRecord): void
  /** One finished Model Gateway call: its model_calls row with run.model_called and run.model_returned; answers its id. */
  recordModelCall(call: ModelCallRecord): string
  storeArtifact(input: StoreArtifactInput): Artifact
  getTask(id: string): TaskView | null
  listTasks(q: { before?: string; limit: number }): Task[]
  eventsAfter(seq: number, limit: number): Event[]
  /** Queued tasks, oldest first, for the Supervisor. */
  listQueuedTasks(limit: number): Task[]
  /** Runs that have not ended, oldest first, for the Supervisor. */
  activeRuns(): ActiveRun[]
  getRun(id: string): ActiveRun | null
}

function crewContract(row: CrewRow): Crew {
  return { ...row, created_at: iso(row.created_at) }
}

function botContract(row: BotRow): Bot {
  return { ...row, created_at: iso(row.created_at), updated_at: iso(row.updated_at) }
}

function measures(events: Event[]): TaskMeasures {
  const created = events.find((e) => e.type === 'task.created')
  const firstModelCall = events.find((e) => e.type === 'run.model_called')
  const handoff =
    created !== undefined && firstModelCall?.type === 'run.model_called'
      ? Date.parse(firstModelCall.payload.received_at) - Date.parse(created.at)
      : null
  const called = new Map<string, { tool: string; received_at: string }>()
  const tool_calls: TaskMeasures['tool_calls'] = []
  for (const e of events) {
    if (e.type === 'run.tool_called') called.set(e.payload.call_id, e.payload)
    if (e.type !== 'run.tool_returned' || e.payload.forwarded_at === null) continue
    const call = called.get(e.payload.call_id)
    if (call === undefined) continue
    tool_calls.push({
      call_id: e.payload.call_id,
      tool: call.tool,
      overhead_ms: Date.parse(e.payload.forwarded_at) - Date.parse(call.received_at),
    })
  }
  return { handoff_ms: handoff, tool_calls }
}

export function createTaskService(
  store: CrewStore,
  opts: { now?: () => number; newId?: (prefix: string) => string } = {},
): TaskService {
  const ctx: Ctx = {
    store,
    crewId: store.crewId,
    now: opts.now ?? Date.now,
    newId: opts.newId ?? ((prefix) => `${prefix}_${randomUUID()}`),
    forwardedAt: new Map(),
  }
  const setupActor: Actor = { kind: 'system', ref: null }

  return {
    ensureCrew(input) {
      if (input.id !== ctx.crewId) {
        throw new TaskServiceError(
          'bad_request',
          `task service: crew ${input.id} is not this store's crew ${ctx.crewId}`,
        )
      }
      return store.transact((tx) => {
        const existing = tx.crews.get(input.id)
        if (existing !== null) return crewContract(existing)
        const at = ctx.now()
        const row: CrewRow = { ...input, crew_id: input.id, status: 'active', created_at: at }
        appendEvent(tx, ctx, at, {
          type: 'crew.created',
          task_id: null,
          run_id: null,
          actor: setupActor,
          payload: { crew: crewContract(row) },
          trace_id: ctx.newId('trace'),
          idempotency_key: `crew.created:${input.id}`,
        })
        tx.crews.insert(row)
        return crewContract(row)
      })
    },

    ensureBot(input) {
      return store.transact((tx) => {
        const existing = tx.bots.get(input.id)
        if (existing !== null) return botContract(existing)
        const at = ctx.now()
        const row: BotRow = { ...input, crew_id: ctx.crewId, status: 'active', created_at: at, updated_at: at }
        appendEvent(tx, ctx, at, {
          type: 'bot.created',
          task_id: null,
          run_id: null,
          actor: setupActor,
          payload: { bot: botContract(row) },
          trace_id: ctx.newId('trace'),
          idempotency_key: `bot.created:${input.id}`,
        })
        tx.bots.insert(row)
        return botContract(row)
      })
    },

    createTask(input, actor, idempotencyKey) {
      const checked = validateNewTask(input)
      if (!checked.ok) throw new TaskServiceError('bad_request', `task service: ${checked.errors.join('; ')}`)
      if ((input.depends_on ?? []).length > 0) {
        throw new TaskServiceError('bad_request', 'task service: Phase 1 tasks have no dependencies')
      }
      return store.transact((tx) => {
        const existing = tx.tasks.byIdempotencyKey(idempotencyKey)
        if (existing !== null) return taskContract(existing, true)
        const bot = tx.bots.get(input.assignee_bot_id)
        if (bot === null || bot.crew_id !== ctx.crewId) {
          throw new TaskServiceError('bad_request', `task service: no bot ${input.assignee_bot_id} in this crew`)
        }
        const originRef = actor.ref ?? tx.crews.get(ctx.crewId)?.owner
        if (originRef === undefined) {
          throw new TaskServiceError('bad_request', 'task service: the task has no owner reference for its origin')
        }
        const at = ctx.now()
        const id = ctx.newId('task')
        const row: TaskRow = {
          id,
          crew_id: ctx.crewId,
          root_id: id,
          parent_id: null,
          origin: { kind: 'owner', ref: originRef },
          assignee_bot_id: input.assignee_bot_id,
          title: input.title,
          intent: input.intent,
          spec: input.spec,
          inputs: input.inputs,
          done_when: input.done_when,
          authority: input.authority,
          depends_on: [],
          idempotency_key: idempotencyKey,
          state: 'queued',
          waiting_on: null,
          outcome: null,
          result: null,
          trace_id: ctx.newId('trace'),
          created_at: at,
          updated_at: at,
        }
        appendEvent(tx, ctx, at, {
          type: 'task.created',
          task_id: id,
          run_id: null,
          actor,
          payload: { task: taskContract(row, false) },
          trace_id: row.trace_id,
          idempotency_key: `task.created:${id}`,
        })
        tx.tasks.insert(row)
        tx.jobs.enqueue({
          kind: TASK_START_JOB,
          payload: { task_id: id },
          run_at: at,
          max_attempts: JOB_MAX_ATTEMPTS,
          dedupe_key: `${TASK_START_JOB}:${id}`,
        })
        return taskContract(row, true)
      })
    },

    transitionTask(taskId, to, detail, actor) {
      return store.transact((tx) =>
        taskContract(applyTransition(tx, ctx, requireTask(tx, taskId), to, detail, actor, ctx.now()), true),
      )
    },

    createRun: (taskId, backend) => createRun(ctx, taskId, backend),
    setRunSandbox: (runId, sandboxRef) => setRunSandbox(ctx, runId, sandboxRef),
    endRun: (runId, end, actor) => endRun(ctx, runId, end.errorClass, actor),
    acceptRunReport: (runId, report) => acceptRunReport(ctx, runId, report),
    recordToolCall: (runId, call) => recordToolCall(ctx, runId, call),
    recordToolReturn: (runId, ret) => recordToolReturn(ctx, runId, ret),
    recordModelCall: (call) => recordModelCall(ctx, call),

    storeArtifact(input) {
      // The file is committed before its row and event, so a crash in between leaves only an unreferenced file.
      const file = store.artifacts.put(input.bytes)
      return store.transact((tx) => {
        const task = requireTask(tx, input.taskId)
        const run = requireRun(tx, input.runId)
        if (run.task_id !== task.id) {
          throw new TaskServiceError('bad_request', `task service: run ${run.id} does not belong to task ${task.id}`)
        }
        const existing = tx.artifacts.forTask(task.id).find((a) => a.name === input.name)
        if (existing !== undefined) {
          if (existing.sha256 === file.sha256) return artifactContract(existing)
          throw new TaskServiceError(
            'conflict',
            `task service: task ${task.id} already has a different artifact named ${input.name}`,
          )
        }
        const at = ctx.now()
        const row = {
          id: ctx.newId('art'),
          crew_id: ctx.crewId,
          task_id: task.id,
          run_id: run.id,
          name: input.name,
          media_type: input.mediaType,
          size: file.size,
          sha256: file.sha256,
          storage_ref: file.storageRef,
          trust: input.trust,
          created_at: at,
        }
        appendEvent(tx, ctx, at, {
          type: 'artifact.stored',
          task_id: task.id,
          run_id: run.id,
          actor: { kind: 'tool_gateway', ref: null },
          payload: { artifact: artifactContract(row) },
          trace_id: task.trace_id,
          idempotency_key: `artifact.stored:${row.id}`,
        })
        tx.artifacts.insert(row)
        return artifactContract(row)
      })
    },

    getTask(id) {
      return store.read((r) => {
        const task = r.tasks.get(id)
        if (task === null) return null
        const events = r.events.forTask(id).map(eventContract)
        return {
          task: taskContract(task, true),
          runs: r.runs.forTask(id).map(runContract),
          events,
          artifacts: r.artifacts.forTask(id).map(artifactContract),
          measures: measures(events),
        }
      })
    },

    listTasks(q) {
      return store.read((r) => r.tasks.list(q).map((t) => taskContract(t, true)))
    },

    eventsAfter(seq, limit) {
      return store.read((r) => r.events.after(seq, limit).map(eventContract))
    },

    listQueuedTasks(limit) {
      return store.read((r) =>
        allTasks(r)
          .filter((t) => t.state === 'queued')
          .reverse()
          .slice(0, limit)
          .map((t) => taskContract(t, true)),
      )
    },

    activeRuns() {
      return store.read((r) =>
        allTasks(r)
          .reverse()
          .flatMap((t) => r.runs.forTask(t.id))
          .filter((run) => run.state !== 'ended')
          .map((run) => ({
            ...runContract(run),
            last_heartbeat_at: run.last_heartbeat_at === null ? null : iso(run.last_heartbeat_at),
          })),
      )
    },

    getRun(id) {
      return store.read((r) => {
        const run = r.runs.get(id)
        if (run === null) return null
        return {
          ...runContract(run),
          last_heartbeat_at: run.last_heartbeat_at === null ? null : iso(run.last_heartbeat_at),
        }
      })
    },
  }
}
