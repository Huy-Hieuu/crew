import type { CrewState, PeerGrant } from '../crew/types'
import { money, peerStatus } from '../status'
import { useConsole } from '../store'
import { StateTag } from './parts'

const grantText = (grant: PeerGrant) =>
  grant.services.length === 0
    ? 'Nothing yet'
    : `${grant.services.join(', ')}, up to ${money(grant.budget.amount)} a task${grant.needsApproval ? ', with approval' : ''}`

/** The paired Crews: what each side may ask of the other, and the work sent across. */
export function NetworkPanel({ crew }: { crew: CrewState }) {
  const selection = useConsole((state) => state.selection)
  const select = useConsole((state) => state.select)

  return (
    <section className="panel" data-panel-id="network">
      <header className="panel__head">
        <h2>Crew network</h2>
        <span className="panel__aside">{crew.peers.length} paired</span>
      </header>
      {crew.peers.length === 0 && <p className="empty">No paired Crews. Pair with one to delegate work to it.</p>}
      {crew.peers.map((peer) => {
        const sent = crew.peerTasks.filter((task) => task.peerId === peer.id)
        const cost = sent.reduce((sum, task) => sum + task.costUsd, 0)
        const active = selection?.kind === 'peer' && selection.id === peer.id
        return (
          <article key={peer.id} className="peer">
            <button
              type="button"
              className="roster__row"
              aria-pressed={active}
              onClick={() => select(active ? null : { kind: 'peer', id: peer.id })}
            >
              <span className="roster__name">{peer.name}</span>
              <span className="roster__role">
                {sent.length === 0
                  ? 'No tasks sent yet'
                  : `${sent.length} ${sent.length === 1 ? 'task' : 'tasks'} sent${cost > 0 ? `, ${money(cost)}` : ''}`}
              </span>
              <StateTag status={peerStatus(crew, peer)} />
            </button>
            {/* The grants and the key show once the owner picks the Crew, so the column fits a laptop screen. */}
            {active && (
              <dl className="facts">
                <div>
                  <dt>You may ask</dt>
                  <dd>{grantText(peer.outboundGrant)}</dd>
                </div>
                <div>
                  <dt>They may ask</dt>
                  <dd>{grantText(peer.inboundGrant)}</dd>
                </div>
                <div>
                  <dt>Pinned key</dt>
                  <dd className="mono">{peer.keyFingerprint}</dd>
                </div>
              </dl>
            )}
          </article>
        )
      })}
    </section>
  )
}
