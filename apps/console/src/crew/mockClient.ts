import type { CrewClient } from './client'
import { CREW_ID, ROOT_TASK_ID, initialSnapshot, scenario, type GateAnswer, type ScriptStep } from './scenario'
import type { CrewEvent, EventInput } from './types'

export interface MockCrewClient extends CrewClient {
  /** Freezes or continues the simulated Crew. A real Crew has no such switch. */
  setPaused(paused: boolean): void
  dispose(): void
}

/** A simulated Crew that plays the MVP scenario as an event stream, in place of a Crew server. */
export function createMockCrewClient(): MockCrewClient {
  const log: CrewEvent[] = []
  const listeners = new Set<(event: CrewEvent) => void>()
  const startedAt = Date.now()
  let script: Generator<ScriptStep, void, GateAnswer | undefined> | null = null
  let gate: string | null = null
  let paused = false
  let timer: ReturnType<typeof setTimeout> | undefined
  // The event that is waiting for its moment, and how long it still has to wait.
  let due: { event: EventInput; remaining: number; since: number } | null = null

  const emit = (input: EventInput) => {
    const event: CrewEvent = {
      ...input,
      seq: log.length + 1,
      crewId: CREW_ID,
      traceId: ROOT_TASK_ID,
      at: Date.now() - startedAt,
    }
    log.push(event)
    listeners.forEach((listener) => listener(event))
  }

  const arm = () => {
    if (!due || paused) return
    due.since = Date.now()
    timer = setTimeout(() => {
      const { event } = due!
      due = null
      emit(event)
      advance()
    }, due.remaining)
  }

  const advance = (answer?: GateAnswer) => {
    while (script) {
      const next = script.next(answer)
      answer = undefined
      if (next.done) {
        script = null
      } else if ('gate' in next.value) {
        gate = next.value.gate
        return
      } else if (next.value.wait === 0) {
        emit(next.value.event)
      } else {
        due = { event: next.value.event, remaining: next.value.wait, since: 0 }
        arm()
        return
      }
    }
  }

  return {
    getSnapshot: async () => initialSnapshot(),

    subscribe(afterSeq, onEvent) {
      log.filter((event) => event.seq > afterSeq).forEach(onEvent)
      listeners.add(onEvent)
      return () => listeners.delete(onEvent)
    },

    async stateGoal(intent) {
      if (script || log.length > 0) throw new Error('The simulated Crew takes one goal. Start a new one to replay.')
      script = scenario(intent)
      advance()
    },

    async decideApproval(approvalId, decision, words) {
      if (gate !== approvalId) throw new Error(`Approval ${approvalId} is not waiting for a decision.`)
      gate = null
      advance({ decision, words })
    },

    setPaused(next) {
      if (paused === next) return
      paused = next
      if (!paused) return arm()
      clearTimeout(timer)
      if (due) due.remaining = Math.max(0, due.remaining - (Date.now() - due.since))
    },

    dispose() {
      clearTimeout(timer)
      script = null
      due = null
      listeners.clear()
    },
  }
}
