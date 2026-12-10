import { useState, type FormEvent } from 'react'
import { pendingApprovals, rootTask, totalSpend } from '../crew/reducer'
import { SAMPLE_GOAL } from '../crew/scenario'
import type { CrewState } from '../crew/types'
import { money } from '../status'
import { useConsole, type PanelId } from '../store'
import { ViewSwitch } from '../ViewSwitch'
import { ApprovalsPanel } from './ApprovalsPanel'
import { BotPanel } from './BotPanel'
import { GoalPanel } from './GoalPanel'
import { NetworkPanel } from './NetworkPanel'

const TABS: { id: PanelId; label: string }[] = [
  { id: 'goal', label: 'Goal' },
  { id: 'needs', label: 'Needs you' },
  { id: 'bots', label: 'Bots' },
  { id: 'network', label: 'Network' },
]

function TopBar({ crew }: { crew: CrewState }) {
  const paused = useConsole((state) => state.paused)
  const setPaused = useConsole((state) => state.setPaused)
  const startGoal = useConsole((state) => state.startGoal)
  const root = rootTask(crew)
  const waiting = pendingApprovals(crew).length
  const done = root?.state === 'completed' || root?.state === 'failed'
  const status = !root ? 'No goal yet' : done ? 'Goal finished' : paused ? 'Paused' : waiting ? 'Needs you' : 'Working'

  return (
    <header className="topbar">
      <div className="topbar__start">
        <div className="brand">
          <span className="brand__mark">Crew</span>
          <span className="brand__crew">{crew.crew.name}</span>
        </div>
        <ViewSwitch view="office" />
      </div>
      <div className="transport">
        <span className="transport__tag">Simulation</span>
        <span className="transport__status" data-live={Boolean(root) && !done && !paused}>
          {status}
        </span>
        <button type="button" className="chip" onClick={() => setPaused(!paused)} disabled={!root || done}>
          {paused ? 'Resume' : 'Pause'}
        </button>
        <button type="button" className="chip" onClick={() => void startGoal(root?.intent ?? SAMPLE_GOAL)}>
          Replay
        </button>
      </div>
      <div className="meter" aria-label="Spend on this goal">
        <span className="meter__label">Spend</span>
        <span className="meter__value">{money(totalSpend(crew))}</span>
        <span className="meter__label">of {money(crew.crew.budget.amount)}</span>
      </div>
    </header>
  )
}

function GoalBar() {
  const startGoal = useConsole((state) => state.startGoal)
  const [text, setText] = useState('')
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const intent = text.trim()
    if (!intent) return
    setText('')
    void startGoal(intent)
  }
  return (
    <div className="goalbar">
      <form className="goalbar__form" onSubmit={submit}>
        <label className="visually-hidden" htmlFor="goal">
          Goal for your Crew
        </label>
        <input
          id="goal"
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder="Describe a goal for your Crew"
          autoComplete="off"
        />
        <button type="submit" className="button button--primary" disabled={!text.trim()}>
          Start goal
        </button>
      </form>
      <p className="goalbar__note">This Crew is simulated. Any goal plays the same scripted plan.</p>
    </div>
  )
}

/** The panels over the scene: what needs the owner, what everyone is doing, and what it costs. */
export function Hud() {
  const crew = useConsole((state) => state.crew)
  const panel = useConsole((state) => state.panel)
  const showPanel = useConsole((state) => state.showPanel)
  const closeUp = useConsole((state) => state.focus.kind !== 'overview')
  if (!crew) return null
  const waiting = pendingApprovals(crew).length

  return (
    <div className="hud" data-panel={panel} data-closeup={closeUp}>
      <TopBar crew={crew} />
      <nav className="hud__tabs" aria-label="Panels">
        {TABS.map((tab) => (
          <button key={tab.id} type="button" aria-pressed={panel === tab.id} onClick={() => showPanel(tab.id)}>
            {tab.label}
            {tab.id === 'needs' && waiting > 0 && <span className="count">{waiting}</span>}
          </button>
        ))}
      </nav>
      <div className="hud__left">
        <GoalPanel crew={crew} />
      </div>
      <div className="hud__right">
        <ApprovalsPanel crew={crew} />
        <BotPanel crew={crew} />
        <NetworkPanel crew={crew} />
      </div>
      <GoalBar />
    </div>
  )
}
