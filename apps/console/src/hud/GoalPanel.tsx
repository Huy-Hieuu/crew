import { useState } from 'react'
import { childTasks, rootTask, taskCost } from '../crew/reducer'
import type { CrewState, Task } from '../crew/types'
import { describeEvent, money, taskStatus } from '../status'
import { useConsole, type Selection } from '../store'
import { activityColor } from '../theme'
import { StateTag } from './parts'

type View = 'tasks' | 'timeline'

function TaskRow({ crew, task }: { crew: CrewState; task: Task }) {
  const select = useConsole((state) => state.select)
  const status = taskStatus(crew, task)
  const bot = crew.bots.find((candidate) => candidate.id === task.assigneeBotId)
  const peer = crew.peers.find((candidate) => candidate.id === task.peerId)
  const target: Selection | null = bot ? { kind: 'bot', id: bot.id } : peer ? { kind: 'peer', id: peer.id } : null
  const cost = taskCost(crew, task.id)
  return (
    <button type="button" className="task" onClick={() => select(target)} disabled={!target}>
      <span className="dot" style={{ background: activityColor[status.activity] }} />
      <span className="task__title">{task.title}</span>
      <span className="task__cost">{cost > 0 ? money(cost) : ''}</span>
      <span className="task__meta">
        <span>{bot?.name ?? (peer ? `${peer.name}, over A2A` : 'Unassigned')}</span>
        <span style={{ color: activityColor[status.activity] }}>{status.text}</span>
      </span>
    </button>
  )
}

/** The goal in the owner's words, what the Chief said, and the task tree or the event timeline under it. */
export function GoalPanel({ crew }: { crew: CrewState }) {
  const events = useConsole((state) => state.events)
  const [view, setView] = useState<View>('tasks')
  const root = rootTask(crew)

  if (!root) {
    return (
      <section className="panel" data-panel-id="goal">
        <header className="panel__head">
          <h2>Goal</h2>
        </header>
        <p className="empty">No goal yet. Describe one below and the Chief plans it.</p>
      </section>
    )
  }

  const chiefSaid = crew.messages.findLast((message) => message.from === 'chief')
  const children = childTasks(crew, root.id)

  return (
    <section className="panel panel--goal" data-panel-id="goal">
      <header className="panel__head">
        <h2>Goal</h2>
        <StateTag status={taskStatus(crew, root)} />
      </header>
      <p className="goal__intent">{root.intent}</p>
      {chiefSaid && (
        <p className="goal__chief">
          <strong>Chief of Staff</strong>
          {chiefSaid.text}
        </p>
      )}

      <div className="segmented" role="group" aria-label="Goal view">
        {(['tasks', 'timeline'] as const).map((option) => (
          <button key={option} type="button" aria-pressed={view === option} onClick={() => setView(option)}>
            {option === 'tasks' ? `Tasks ${children.length}` : `Timeline ${events.length}`}
          </button>
        ))}
      </div>

      {view === 'tasks' ? (
        <div className="panel__scroll">
          {children.length === 0 ? (
            <p className="empty">The Chief is planning. Tasks show up here as it delegates.</p>
          ) : (
            <ol className="tree">
              {children.map((task) => (
                <li key={task.id}>
                  <TaskRow crew={crew} task={task} />
                </li>
              ))}
            </ol>
          )}
        </div>
      ) : (
        <ol className="timeline panel__scroll">
          {events
            .slice(-80)
            .reverse()
            .map((event) => (
              <li key={event.seq}>
                <span className="timeline__seq">{event.seq}</span>
                <span>{describeEvent(event, crew)}</span>
              </li>
            ))}
        </ol>
      )}
    </section>
  )
}
