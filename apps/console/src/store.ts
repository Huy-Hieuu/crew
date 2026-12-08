import { create } from 'zustand'
import type { ApprovalDecision } from './crew/client'
import { createMockCrewClient, type MockCrewClient } from './crew/mockClient'
import { applyEvent } from './crew/reducer'
import { CHIEF_ID } from './crew/scenario'
import type { CrewEvent, CrewState } from './crew/types'

export type Selection = { kind: 'bot'; id: string } | { kind: 'peer'; id: string }

/** Where the camera looks. The owner's selection wins; otherwise the view follows the action. */
export type Focus = { kind: 'overview' } | { kind: 'bot'; id: string } | { kind: 'network' }

/** The HUD panels. On a narrow window only one shows at a time. */
export type PanelId = 'goal' | 'needs' | 'bots' | 'network'

interface ConsoleStore {
  crew: CrewState | null
  events: CrewEvent[]
  selection: Selection | null
  focus: Focus
  panel: PanelId
  paused: boolean
  error: string | null
  startGoal(intent: string): Promise<void>
  decide(approvalId: string, decision: ApprovalDecision): Promise<void>
  select(selection: Selection | null): void
  showPanel(panel: PanelId): void
  setPaused(paused: boolean): void
}

const overview: Focus = { kind: 'overview' }

/** Follows the action: picks the camera focus for an event, or keeps the current one. */
function follow(event: CrewEvent, crew: CrewState, focus: Focus): Focus {
  switch (event.type) {
    case 'chief.turn_started':
      return { kind: 'bot', id: CHIEF_ID }
    case 'chief.turn_ended':
    case 'peer.result_received':
      return overview
    case 'run.lost': {
      const run = crew.runs.find((candidate) => candidate.id === event.runId)
      return run ? { kind: 'bot', id: run.botId } : focus
    }
    case 'task.state_changed': {
      const task = crew.tasks.find((candidate) => candidate.id === event.taskId)
      const watched = focus.kind === 'bot' && focus.id !== CHIEF_ID && task?.assigneeBotId === focus.id
      return watched && event.payload.to === 'completed' ? overview : focus
    }
    // The door and the office behind it stay in one picture, from the request until the result is back.
    case 'approval.requested':
    case 'peer.task_sent':
      return { kind: 'network' }
    default:
      return focus
  }
}

const focusOf = (selection: Selection | null): Focus =>
  !selection ? overview : selection.kind === 'bot' ? selection : { kind: 'network' }

// The Crew behind the Console. Replace the mock with an HTTP client of the same interface to go live.
let client: MockCrewClient | null = null

export const useConsole = create<ConsoleStore>((set) => ({
  crew: null,
  events: [],
  selection: null,
  focus: overview,
  panel: 'goal',
  paused: false,
  error: null,

  async startGoal(intent) {
    // The simulated Crew takes one goal, so every goal starts a fresh Crew. A real Crew keeps its history.
    client?.dispose()
    const mine = (client = createMockCrewClient())
    const snapshot = await mine.getSnapshot()
    if (client !== mine) return
    set({ crew: snapshot, events: [], selection: null, focus: overview, panel: 'goal', paused: false, error: null })
    mine.subscribe(snapshot.lastSeq, (event) =>
      set((state) => {
        if (!state.crew) return state
        const crew = applyEvent(state.crew, event)
        return {
          crew,
          events: [...state.events, event],
          focus: state.selection ? state.focus : follow(event, crew, state.focus),
          // What needs the owner comes to the front.
          panel: event.type === 'approval.requested' ? 'needs' : state.panel,
        }
      }),
    )
    await mine.stateGoal(intent)
  },

  async decide(approvalId, decision) {
    try {
      await client?.decideApproval(approvalId, decision, decision === 'approved' ? 'Approved, this once.' : 'Denied.')
      set({ error: null })
    } catch (cause) {
      set({ error: cause instanceof Error ? cause.message : 'The decision could not be recorded. Try again.' })
    }
  },

  select(selection) {
    set((state) => ({
      selection,
      focus: focusOf(selection),
      panel: !selection ? state.panel : selection.kind === 'bot' ? 'bots' : 'network',
    }))
  },

  showPanel(panel) {
    set({ panel })
  },

  setPaused(paused) {
    client?.setPaused(paused)
    set({ paused })
  },
}))
