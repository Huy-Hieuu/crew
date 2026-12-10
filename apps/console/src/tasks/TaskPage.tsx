import type { DoneCheck, Event, Task, TaskView } from '@crew/contracts'
import { useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent } from 'react'
import { StateIcon, StateTag } from '../hud/parts'
import { navigate, routeHref, type Route } from '../route'
import { activityColor, activityRing } from '../theme'
import type { Activity } from '../crew/reducer'
import type { Status } from '../status'
import { ViewSwitch } from '../ViewSwitch'
import { ApiError, createTaskApi, type StreamStatus, type TaskApi } from './api'
import {
  applyEvents,
  buildTimeline,
  emptyCrew,
  formatBytes,
  formatCost,
  formatDuration,
  formatTokens,
  knownTask,
  taskList,
  taskStatus,
  withListed,
  type CrewLive,
  type TaskListItem,
  type Timeline,
  type TimelineRow,
} from './timeline'
import './tasks.css'

const defaultApi = createTaskApi()

/** How long new events for the selected task gather before its view, with fresh measures, is read again. */
const VIEW_REFRESH_MS = 400
/** Stream events are applied in batches, so a replay of a long history renders once and not once per event. */
const FLUSH_MS = 50

// --- Times ---

const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
const day = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })

function timeOfDay(at: string | undefined): string {
  return at ? clock.format(new Date(at)) : ''
}

/** The time of today's tasks, and the date as well for older ones. */
function created(at: string | undefined): string {
  if (!at) return 'unknown'
  const date = new Date(at)
  const today = new Date().toDateString() === date.toDateString()
  return today ? clock.format(date) : `${day.format(date)}, ${clock.format(date)}`
}

// --- State marks ---

/** The ring under a station in the office, flat: the same shape per state, so a state never reads by colour alone. */
function StateRing({ activity, size = 18 }: { activity: Activity; size?: number }) {
  const { arcs, drawn, inner } = activityRing[activity]
  const outer = 0.93
  const radius = ((inner + outer) / 2) * 9
  const width = (outer - inner) * 9 + 0.6
  const circumference = 2 * Math.PI * radius
  const arc = circumference / arcs
  return (
    <svg className="ring" width={size} height={size} viewBox="0 0 20 20" aria-hidden="true">
      <circle
        cx="10"
        cy="10"
        r={radius}
        fill="none"
        stroke={activityColor[activity]}
        strokeWidth={width}
        strokeDasharray={drawn >= 1 ? undefined : `${arc * drawn} ${arc * (1 - drawn)}`}
        transform="rotate(-90 10 10)"
      />
    </svg>
  )
}

function StateBadge({ status, testId, state }: { status: Status; testId?: string; state: string }) {
  return (
    <span className="tstate" data-testid={testId} data-state={state}>
      <StateRing activity={status.activity} size={16} />
      <StateTag status={status} />
    </span>
  )
}

// --- Messages ---

function unreachable(error: unknown): boolean {
  return error instanceof ApiError ? error.unreachable : true
}

function Notice({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="notice">
      <p className="notice__title">{title}</p>
      {children && <div className="notice__text">{children}</div>}
    </div>
  )
}

function ServerDown() {
  return (
    <Notice title="The Crew server does not answer">
      <p>
        The page reads the Crew API under <code>/api</code>. Start the server with <code>npm start</code> at the
        repository root.
      </p>
      <p>The page keeps trying and fills in on its own once the server is up.</p>
    </Notice>
  )
}

// --- The list ---

function TaskRow({ item, selected }: { item: TaskListItem; selected: boolean }) {
  const { task, status } = item
  const open = (event: MouseEvent) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
    event.preventDefault()
    if (!selected) navigate({ task: task.id })
  }
  return (
    <li>
      <a
        className="trow"
        href={routeHref({ task: task.id })}
        aria-current={selected ? 'true' : undefined}
        data-task-id={task.id}
        data-state={task.state}
        onClick={open}
      >
        <StateRing activity={status.activity} />
        <span className="trow__title">{task.title}</span>
        <span className="trow__meta">
          <span>{item.bot}</span>
          <span className="mono">{created(task.created_at)}</span>
        </span>
        <span className="trow__foot">
          <StateTag status={status} />
          <span className="mono trow__handoff">
            hand-off {item.handoff_ms === null ? 'pending' : formatDuration(item.handoff_ms)}
          </span>
        </span>
      </a>
    </li>
  )
}

function TaskList({
  items,
  selected,
  loaded,
  down,
}: {
  items: TaskListItem[]
  selected: string | null
  loaded: boolean
  down: boolean
}) {
  return (
    <section className="panel tpanel tlist" aria-labelledby="tasks-title">
      <div className="panel__head">
        <h2 id="tasks-title">Tasks</h2>
        <span className="panel__aside">{items.length > 0 ? `${items.length}, newest first` : ''}</span>
      </div>
      <div className="panel__scroll">
        {items.length > 0 ? (
          <ol className="tlist__items">
            {items.map((item) => (
              <TaskRow key={item.task.id} item={item} selected={item.task.id === selected} />
            ))}
          </ol>
        ) : down ? (
          <ServerDown />
        ) : !loaded ? (
          <p className="empty">Loading the tasks...</p>
        ) : (
          <Notice title="No tasks yet">
            <p>
              Create one with <code>POST /crews/&#123;crew&#125;/tasks</code> on the Crew API.
            </p>
            <p>It shows here as soon as it is created.</p>
          </Notice>
        )}
      </div>
    </section>
  )
}

// --- The selected task ---

function DoneWhen({ check }: { check: DoneCheck }) {
  switch (check.check) {
    case 'statement':
      return <span className="prose">{check.text}</span>
    case 'artifact_exists':
      return (
        <span>
          An artifact named <code>{check.name}</code> exists
        </span>
      )
    case 'schema_validates':
      return (
        <span>
          Artifact <code>{check.artifact_id}</code> validates against <code>{check.schema_artifact_id}</code>
        </span>
      )
    case 'command_exits_zero':
      return (
        <span>
          <code>{check.argv.join(' ')}</code> exits with 0
        </span>
      )
  }
}

function Contract({ task }: { task: Task }) {
  return (
    <section className="tsection" aria-label="Contract">
      <h3>Intent</h3>
      <p className="tintent">{task.intent}</p>
      <h3>Spec</h3>
      <p className="prose">{task.spec}</p>
      <h3>Done when</h3>
      <ul className="tchecks">
        {task.done_when.map((check, index) => (
          <li key={index}>
            <DoneWhen check={check} />
          </li>
        ))}
      </ul>
      {task.result && (
        <>
          <h3>Result</h3>
          <p className="prose">{task.result.summary}</p>
        </>
      )}
    </section>
  )
}

function Usage({ timeline }: { timeline: Timeline }) {
  const { usage } = timeline
  const cells: [string, string][] = [
    ['Tokens', formatTokens(usage.tokens)],
    ['In / out', `${formatTokens(usage.input_tokens)} / ${formatTokens(usage.output_tokens)}`],
    ['Cost', usage.cost === null ? 'not reported' : formatCost(usage.cost)],
    ['Model calls', String(usage.model_calls)],
    ['Tool calls', String(usage.tool_calls)],
  ]
  return (
    <dl className="tusage" aria-label="Usage totals">
      {cells.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd className="mono">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

function Artifacts({ timeline, api }: { timeline: Timeline; api: TaskApi }) {
  if (timeline.artifacts.length === 0) return <p className="empty">No artifacts yet.</p>
  return (
    <ul className="tartifacts">
      {timeline.artifacts.map((artifact) => (
        <li key={artifact.id}>
          <a href={api.artifactUrl(artifact.id)} target="_blank" rel="noreferrer">
            {artifact.name}
          </a>
          <span className="mono">
            {artifact.media_type}, {formatBytes(artifact.size)}
            {artifact.trust === 'own' ? '' : `, ${artifact.trust}`}
          </span>
        </li>
      ))}
    </ul>
  )
}

const ROW_ACTIVITY: Partial<Record<string, Activity>> = {
  queued: 'queued',
  running: 'running',
  waiting: 'waiting',
  completed: 'completed',
  failed: 'failed',
  canceled: 'idle',
  rejected: 'failed',
}

function Row({ row, api }: { row: TimelineRow; api: TaskApi }) {
  const activity = row.state ? (ROW_ACTIVITY[row.state] ?? 'idle') : null
  const style = activity ? ({ '--row-color': activityColor[activity] } as CSSProperties) : undefined
  return (
    <li className="trow-event" data-kind={row.kind} data-seq={row.seq} data-type={row.type} style={style}>
      <span className="tev__when">
        <time dateTime={row.at}>{timeOfDay(row.at)}</time>
        <span>#{row.seq}</span>
      </span>
      <span className="tev__what">
        <code>{row.type}</code>
        <span className="tev__actor" title={row.actor_ref ?? undefined}>
          {row.actor}
          {row.actor_ref && <span className="mono"> {row.actor_ref}</span>}
        </span>
      </span>
      <span className="tev__summary">
        {activity && <StateIcon activity={activity} />}
        <span className="prose">{row.summary}</span>
        {row.tool && (
          <span className="tev__chips">
            <span className="tchip mono">{row.tool.tool}</span>
            <span className="tchip mono">
              overhead {row.tool.overhead_ms === null ? 'pending' : formatDuration(row.tool.overhead_ms)}
            </span>
          </span>
        )}
        {row.artifact_id && (
          <a className="tev__link" href={api.artifactUrl(row.artifact_id)} target="_blank" rel="noreferrer">
            Open
          </a>
        )}
      </span>
    </li>
  )
}

interface ViewState {
  id: string
  data?: TaskView
  error?: unknown
}

function TaskDetail({
  taskId,
  live,
  view,
  api,
  down,
}: {
  taskId: string | null
  live: CrewLive
  view: ViewState | null
  api: TaskApi
  down: boolean
}) {
  const current = view?.id === taskId ? view : null
  const data = current?.data
  const liveEvents = taskId ? live.events.get(taskId) : undefined
  const timeline = useMemo(
    () =>
      buildTimeline({
        events: [...(data?.events ?? []), ...(liveEvents ?? [])] as Event[],
        measures: data?.measures ?? null,
        artifacts: data?.artifacts ?? [],
        bots: live.bots,
      }),
    [data, liveEvents, live.bots],
  )

  if (!taskId) {
    return (
      <section className="panel tpanel tdetail" aria-label="Task">
        <Notice title="No task selected">
          <p>Pick a task on the left to see its contract and its timeline.</p>
        </Notice>
      </section>
    )
  }

  const task = knownTask(live, taskId) ?? data?.task ?? null
  if (!task) {
    const error = current?.error
    return (
      <section className="panel tpanel tdetail" aria-label="Task">
        {error instanceof ApiError && error.code === 'not_found' ? (
          <Notice title="No such task">
            <p>
              This Crew has no task <code>{taskId}</code>.
            </p>
          </Notice>
        ) : error || down ? (
          <Notice title="Waiting for the Crew server">
            <p>
              Task <code>{taskId}</code> shows here once the server answers.
            </p>
          </Notice>
        ) : (
          <p className="empty">Loading the task...</p>
        )}
      </section>
    )
  }

  const runs = data?.runs ?? []
  const latestRun = live.runs.get(taskId) ?? runs.at(-1) ?? null
  const status = taskStatus(task, latestRun)
  const attempts = Math.max(latestRun?.attempt ?? 0, runs.length)
  const bot = live.bots.get(task.assignee_bot_id) ?? task.assignee_bot_id

  return (
    <section className="panel tpanel tdetail" aria-labelledby="task-title">
      <div className="panel__scroll">
        <header className="thead">
          <h2 id="task-title">{task.title}</h2>
          <StateBadge status={status} testId="task-state" state={task.state} />
        </header>
        <dl className="facts tfacts">
          <div>
            <dt>Bot</dt>
            <dd>{bot}</dd>
          </div>
          <div>
            <dt>Created</dt>
            <dd className="mono">{created(task.created_at)}</dd>
          </div>
          <div>
            <dt>Hand-off</dt>
            <dd className="mono">{timeline.handoff_ms === null ? 'pending' : formatDuration(timeline.handoff_ms)}</dd>
          </div>
          <div>
            <dt>Attempts</dt>
            <dd className="mono">{attempts}</dd>
          </div>
          <div>
            <dt>Task</dt>
            <dd className="mono">{task.id}</dd>
          </div>
        </dl>
        <Contract task={task} />
        <section className="tsection" aria-label="Usage and artifacts">
          <h3>Usage</h3>
          <Usage timeline={timeline} />
          <h3>Artifacts</h3>
          <Artifacts timeline={timeline} api={api} />
        </section>
        <section className="tsection" aria-labelledby="timeline-title">
          <h3 id="timeline-title">Timeline</h3>
          {timeline.rows.length > 0 ? (
            <ol className="tevents">
              {timeline.rows.map((row) => (
                <Row key={row.seq} row={row} api={api} />
              ))}
            </ol>
          ) : (
            <p className="empty">No events yet.</p>
          )}
        </section>
      </div>
    </section>
  )
}

// --- The page ---

const STREAM_TEXT: Record<StreamStatus, string> = {
  connecting: 'Connecting',
  live: 'Live',
  reconnecting: 'Reconnecting',
}

/** The task page: every task of the Crew on the left, the selected task's contract and timeline on the right. */
export function TaskPage({ route, api = defaultApi }: { route: Route; api?: TaskApi }) {
  const { crew, task: taskId } = route
  const [live, setLive] = useState<CrewLive>(emptyCrew)
  const [stream, setStream] = useState<StreamStatus>('connecting')
  const [listError, setListError] = useState<unknown>(null)
  const [listLoaded, setListLoaded] = useState(false)
  const [view, setView] = useState<ViewState | null>(null)

  // The list once at the start and again after each reconnect; the stream from seq 0 keeps it live in between.
  useEffect(() => {
    let stopped = false
    let pending: Event[] = []
    let timer: ReturnType<typeof setTimeout> | undefined
    let listed = false
    const loadList = () =>
      api.listTasks(crew).then(
        (tasks) => {
          if (stopped) return
          listed = true
          setLive((current) => withListed(current, tasks))
          setListError(null)
          setListLoaded(true)
        },
        (error: unknown) => {
          if (!stopped) setListError(error)
        },
      )
    void loadList()
    let wasLive = false
    const stop = api.streamEvents(
      crew,
      0,
      (event) => {
        pending.push(event)
        timer ??= setTimeout(() => {
          timer = undefined
          const batch = pending
          pending = []
          setLive((current) => applyEvents(current, batch))
        }, FLUSH_MS)
      },
      (status) => {
        setStream(status)
        if (status === 'live') {
          // Read the list again after a reconnect, or for the first time when the server was down at the start.
          if (wasLive || !listed) void loadList()
          wasLive = true
        }
      },
    )
    return () => {
      stopped = true
      clearTimeout(timer)
      stop()
      setLive(emptyCrew)
      setListLoaded(false)
    }
  }, [api, crew])

  // The selected task's view: read at once on selection, then again shortly after its new events, for fresh measures.
  const eventCount = taskId ? (live.events.get(taskId)?.length ?? 0) : 0
  const loadedFor = useRef<string | null>(null)
  useEffect(() => {
    if (!taskId) return
    let cancelled = false
    const first = loadedFor.current !== taskId
    loadedFor.current = taskId
    const timer = setTimeout(
      () => {
        api.getTask(taskId).then(
          (data) => {
            if (!cancelled) setView({ id: taskId, data })
          },
          (error: unknown) => {
            // A failed refresh keeps the view already shown.
            if (!cancelled)
              setView((current) => (current?.id === taskId && current.data ? current : { id: taskId, error }))
          },
        )
      },
      first ? 0 : VIEW_REFRESH_MS,
    )
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [api, taskId, eventCount, stream])

  const items = useMemo(() => taskList(live), [live])
  const down = (listError !== null && unreachable(listError)) || (stream === 'reconnecting' && items.length === 0)
  const listFailed = listError !== null && !unreachable(listError)
  const statusText = down && stream !== 'live' ? 'Server unreachable' : STREAM_TEXT[stream]

  return (
    <div className="tasks">
      <header className="topbar">
        <div className="topbar__start">
          <div className="brand">
            <span className="brand__mark">Crew</span>
            <span className="brand__crew">{crew}</span>
          </div>
          <ViewSwitch view="tasks" />
        </div>
        <div className="transport">
          <span className="transport__tag">Crew API</span>
          <span className="transport__status" data-live={stream === 'live'} data-down={down && stream !== 'live'}>
            {statusText}
          </span>
        </div>
        <div className="meter" aria-label="Tasks in this Crew">
          <span className="meter__label">Tasks</span>
          <span className="meter__value">{items.length}</span>
        </div>
      </header>
      <div className="tasks__body">
        {listFailed ? (
          <section className="panel tpanel tlist">
            <Notice title="The task list could not be read">
              <p className="error">{listError instanceof Error ? listError.message : String(listError)}</p>
            </Notice>
          </section>
        ) : (
          <TaskList items={items} selected={taskId} loaded={listLoaded} down={down} />
        )}
        <TaskDetail taskId={taskId} live={live} view={view} api={api} down={down} />
      </div>
    </div>
  )
}
