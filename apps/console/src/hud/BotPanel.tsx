import { botActivity } from '../crew/reducer'
import type { Bot, BotRole, CrewEvent, CrewState } from '../crew/types'
import { botStatus, describeEvent, money } from '../status'
import { useConsole } from '../store'
import { StateTag } from './parts'

const ROLE: Record<BotRole, string> = {
  chief: 'Chief of Staff',
  agent: 'Agent Bot',
  workflow: 'Workflow Bot',
}

function concerns(event: CrewEvent, bot: Bot, runIds: Set<string>) {
  if (event.type === 'bot.created') return event.payload.bot.id === bot.id
  if (bot.role === 'chief') return event.actor.kind === 'chief' || event.type.startsWith('chief.')
  return event.runId !== null && runIds.has(event.runId)
}

function BotDetail({ crew, bot }: { crew: CrewState; bot: Bot }) {
  const events = useConsole((state) => state.events)
  const select = useConsole((state) => state.select)
  const { task, run } = botActivity(crew, bot)
  const runs = crew.runs.filter((candidate) => candidate.botId === bot.id)
  const runIds = new Set(runs.map((candidate) => candidate.id))
  const spent = runs.reduce((sum, candidate) => sum + candidate.usage.costUsd, 0)
  const recent = events
    .filter((event) => concerns(event, bot, runIds))
    .slice(-5)
    .reverse()
  const creator = crew.bots.find((candidate) => candidate.id === bot.createdBy)?.name ?? 'the owner'

  return (
    <section className="panel panel--bots" data-panel-id="bots">
      <header className="panel__head">
        <h2>{bot.name}</h2>
        <StateTag status={botStatus(crew, bot)} />
      </header>
      <div className="panel__scroll bot">
        <p className="bot__role">
          {ROLE[bot.role]}, created by {creator}
        </p>
        <p className="bot__mission">{bot.mission}</p>

        <h3>Working on</h3>
        <p className="bot__task">{task ? task.title : 'Nothing yet.'}</p>

        {bot.workflow && (
          <>
            <h3>
              Workflow {bot.workflow.name}, version {bot.workflow.version}
            </h3>
            <ol className="steps">
              {bot.workflow.steps.map((step, index) => {
                const done = task?.state === 'completed' || (run?.step != null && index < run.step)
                const current = task?.state === 'running' && run?.step === index
                return (
                  <li key={step.id} data-state={done ? 'done' : current ? 'current' : 'pending'}>
                    <span>{step.title}</span>
                    <code>{step.kind}</code>
                  </li>
                )
              })}
            </ol>
          </>
        )}

        <h3>Tools and permissions</h3>
        <ul className="perms">
          {bot.permissions.map((permission) => (
            <li key={permission.resource}>
              <code>{permission.resource}</code>
              <span data-effect={permission.effect}>{permission.effect}</span>
            </li>
          ))}
        </ul>

        <h3>Budget</h3>
        <div className="budget">
          <div className="budget__bar" role="img" aria-label={`${money(spent)} of ${money(bot.budget.amount)} spent`}>
            <span style={{ width: `${Math.min(100, (spent / bot.budget.amount) * 100)}%` }} />
          </div>
          <span className="budget__text">
            {money(spent)} of {money(bot.budget.amount)}
          </span>
        </div>

        <dl className="facts">
          <div>
            <dt>Backend</dt>
            <dd>{bot.backend}</dd>
          </div>
          <div>
            <dt>Model</dt>
            <dd>{bot.model ?? 'None. It runs no model.'}</dd>
          </div>
        </dl>

        <h3>Recent events</h3>
        {recent.length === 0 ? (
          <p className="empty">No events yet.</p>
        ) : (
          <ol className="timeline">
            {recent.map((event) => (
              <li key={event.seq}>
                <span className="timeline__seq">{event.seq}</span>
                <span>{describeEvent(event, crew)}</span>
              </li>
            ))}
          </ol>
        )}
      </div>
      <button type="button" className="button" onClick={() => select(null)}>
        Show all bots
      </button>
    </section>
  )
}

/** The bot the owner picked: mission, tools, permissions, budget and recent events. Otherwise, the roster. */
export function BotPanel({ crew }: { crew: CrewState }) {
  const selection = useConsole((state) => state.selection)
  const select = useConsole((state) => state.select)
  const selected = selection?.kind === 'bot' ? crew.bots.find((bot) => bot.id === selection.id) : undefined
  if (selected) return <BotDetail crew={crew} bot={selected} />

  return (
    <section className="panel panel--bots" data-panel-id="bots">
      <header className="panel__head">
        <h2>Bots</h2>
        <span className="panel__aside">Pick one to inspect it</span>
      </header>
      <ul className="roster panel__scroll">
        {crew.bots.map((bot) => (
          <li key={bot.id}>
            <button type="button" className="roster__row" onClick={() => select({ kind: 'bot', id: bot.id })}>
              <span className="roster__name">{bot.name}</span>
              <span className="roster__role">{ROLE[bot.role]}</span>
              <StateTag status={botStatus(crew, bot)} />
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}
