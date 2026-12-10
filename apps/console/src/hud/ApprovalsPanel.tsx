import { pendingApprovals } from '../crew/reducer'
import type { CrewState, RiskClass } from '../crew/types'
import { useConsole } from '../store'
import { StateTag } from './parts'

const RISK: Record<RiskClass, string> = {
  external_send: 'it sends data outside your Crew',
  spend: 'it spends money',
  destructive: 'it cannot be undone',
}

/** What needs the owner, oldest first. Only the owner can decide; the Chief has no approve tool. */
export function ApprovalsPanel({ crew }: { crew: CrewState }) {
  const decide = useConsole((state) => state.decide)
  const error = useConsole((state) => state.error)
  const pending = pendingApprovals(crew)
  const decided = crew.approvals.filter((approval) => approval.state !== 'pending')

  return (
    <section className="panel" data-panel-id="needs" data-urgent={pending.length > 0}>
      <header className="panel__head">
        <h2>Needs you</h2>
        {pending.length > 0 && <span className="count">{pending.length}</span>}
      </header>

      {pending.length === 0 && decided.length === 0 && (
        <p className="empty">Nothing needs you. A bot that wants to do something sensitive asks here first.</p>
      )}

      {pending.map((approval) => (
        <article key={approval.id} className="approval">
          <p className="approval__ask">{approval.action.summary}</p>
          <dl className="facts">
            {approval.action.details.map((detail) => (
              <div key={detail.label}>
                <dt>{detail.label}</dt>
                <dd>{detail.value}</dd>
              </div>
            ))}
          </dl>
          <p className="approval__why">
            The {approval.requestedBy} asks because {RISK[approval.riskClass]}. Nothing leaves until you decide.
          </p>
          <div className="approval__actions">
            <button
              type="button"
              className="button button--primary"
              onClick={() => void decide(approval.id, 'approved')}
            >
              Approve
            </button>
            <button type="button" className="button" onClick={() => void decide(approval.id, 'denied')}>
              Deny
            </button>
          </div>
        </article>
      ))}

      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}

      {decided.map((approval) => (
        <p key={approval.id} className="decision">
          <StateTag
            status={{ activity: approval.state === 'approved' ? 'completed' : 'failed', text: approval.state }}
          />
          <span>{approval.action.summary}</span>
        </p>
      ))}
    </section>
  )
}
