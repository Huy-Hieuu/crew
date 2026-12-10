import type { ApprovalDecision } from './client'
import { CREW_ID, ROOT_TASK_ID, SAMPLE_GOAL, scenario } from './scenario'
import type { CrewEvent } from './types'

/** One beat of a played script: the event, and how long the script waited before it. */
export interface Beat {
  /** Milliseconds. */
  wait: number
  event: CrewEvent
  /** True for the first event after the owner answered the approval. */
  afterGate: boolean
}

/** Plays the whole script without timers, answering the approval gate with `decision`. For tests. */
export function playBeats(decision: ApprovalDecision): Beat[] {
  const beats: Beat[] = []
  const script = scenario(SAMPLE_GOAL)
  let afterGate = false
  let next = script.next()
  while (!next.done) {
    if ('gate' in next.value) {
      afterGate = true
      next = script.next({ decision, words: 'Go ahead, this once.' })
      continue
    }
    const { wait, event } = next.value
    beats.push({
      wait,
      afterGate,
      event: { ...event, seq: beats.length + 1, crewId: CREW_ID, traceId: ROOT_TASK_ID, at: 0 },
    })
    afterGate = false
    next = script.next()
  }
  return beats
}

export const play = (decision: ApprovalDecision): CrewEvent[] => playBeats(decision).map((beat) => beat.event)
