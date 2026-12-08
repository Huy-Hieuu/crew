import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalDecision } from './client'
import { createMockCrewClient } from './mockClient'
import { applyEvent, botActivity, foldEvents, isTerminal, pendingApprovals, rootTask, totalSpend } from './reducer'
import { APPROVAL_ID, CREW_ID, DELEGATED_TASK_ID, ROOT_TASK_ID, SAMPLE_GOAL, initialSnapshot, scenario } from './scenario'
import type { CrewEvent } from './types'

/** Plays the whole script without timers, answering the approval gate with `decision`. */
function play(decision: ApprovalDecision): CrewEvent[] {
  const events: CrewEvent[] = []
  const script = scenario(SAMPLE_GOAL)
  let next = script.next()
  while (!next.done) {
    if ('gate' in next.value) {
      next = script.next({ decision, words: 'Go ahead, this once.' })
      continue
    }
    events.push({ ...next.value.event, seq: events.length + 1, crewId: CREW_ID, traceId: ROOT_TASK_ID, at: 0 })
    next = script.next()
  }
  return events
}

const stateAt = (events: CrewEvent[], lastIndex: number) => foldEvents(initialSnapshot(), events.slice(0, lastIndex + 1))

describe('the MVP scenario folded through the reducer', () => {
  const events = play('approved')
  const state = foldEvents(initialSnapshot(), events)

  it('keeps the owner intent word for word and completes the goal', () => {
    const root = rootTask(state)
    expect(root?.intent).toBe(SAMPLE_GOAL)
    expect(root?.state).toBe('completed')
    expect(state.tasks.every((task) => task.state === 'completed')).toBe(true)
    expect(state.chiefTurnActive).toBe(false)
  })

  it('has the Chief create both kinds of bot', () => {
    expect(state.bots.map((bot) => bot.role).sort()).toEqual(['agent', 'agent', 'chief', 'workflow'])
    expect(state.bots.filter((bot) => bot.role !== 'chief').every((bot) => bot.createdBy === 'bot_chief')).toBe(true)
  })

  it('recovers a lost run with a second attempt', () => {
    const attempts = state.runs.filter((run) => run.taskId === 'task_2')
    expect(attempts.map((run) => [run.attempt, run.errorClass])).toEqual([
      [1, 'interrupted'],
      [2, null],
    ])

    const scout = state.bots.find((bot) => bot.name === 'Scout')!
    const lost = events.findIndex((event) => event.type === 'run.lost')
    const retry = events.findIndex((event) => event.type === 'run.started' && event.payload.run.attempt === 2)
    const resumed = events.findIndex((event) => event.type === 'run.output' && event.runId === 'run_3')
    expect(botActivity(stateAt(events, lost), scout).activity).toBe('failed')
    expect(botActivity(stateAt(events, retry), scout).activity).toBe('recovering')
    expect(botActivity(stateAt(events, resumed), scout).activity).toBe('running')
    // The task itself never reached a terminal state while its run was lost.
    expect(stateAt(events, lost).tasks.find((task) => task.id === 'task_2')?.state).toBe('running')
  })

  it('gates the delegation on one approval and records the owner words', () => {
    const requested = events.findIndex((event) => event.type === 'approval.requested')
    const sent = events.findIndex((event) => event.type === 'peer.task_sent')
    expect(requested).toBeGreaterThan(-1)
    expect(sent).toBeGreaterThan(requested)
    expect(state.approvals).toHaveLength(1)
    expect(state.approvals[0]).toMatchObject({ state: 'approved', decidedBy: 'owner', words: 'Go ahead, this once.' })
  })

  it('receives the peer result with a trust label and counts its cost', () => {
    expect(state.peerTasks).toMatchObject([{ taskId: DELEGATED_TASK_ID, state: 'completed', costUsd: 2.5 }])
    expect(state.artifacts.find((artifact) => artifact.name === 'contract-notes.md')?.trust).toBe('from_peer')
    expect(totalSpend(state)).toBeCloseTo(0.42 + 0.31 + 0.38 + 2.5)
  })

  it('writes every state change as a legal step, and a terminal state exactly once', () => {
    const seen = new Map<string, string>()
    for (const event of events) {
      if (event.type === 'task.created') seen.set(event.payload.task.id, event.payload.task.state)
      if (event.type !== 'task.state_changed') continue
      const before = seen.get(event.taskId!)
      expect(before).toBe(event.payload.from)
      expect(isTerminal(event.payload.from)).toBe(false)
      seen.set(event.taskId!, event.payload.to)
    }
  })

  it('is idempotent and ignores a change after a terminal state', () => {
    expect(foldEvents(state, events)).toBe(state)
    const late: CrewEvent = {
      type: 'task.state_changed',
      taskId: ROOT_TASK_ID,
      runId: null,
      actor: { kind: 'supervisor' },
      payload: { from: 'completed', to: 'running' },
      seq: state.lastSeq + 1,
      crewId: CREW_ID,
      traceId: ROOT_TASK_ID,
      at: 0,
    }
    expect(rootTask(applyEvent(state, late))?.state).toBe('completed')
  })
})

describe('a denied approval', () => {
  const state = foldEvents(initialSnapshot(), play('denied'))

  it('fails the delegated task as denied, sends nothing, and still finishes the goal', () => {
    expect(state.tasks.find((task) => task.id === DELEGATED_TASK_ID)).toMatchObject({ state: 'failed', outcome: 'denied' })
    expect(state.peerTasks).toEqual([])
    expect(state.approvals[0]?.state).toBe('denied')
    expect(rootTask(state)?.state).toBe('completed')
  })
})

describe('the mock client', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('streams the scenario, waits at the approval for the owner, and resumes from a sequence number', async () => {
    const client = createMockCrewClient()
    const events: CrewEvent[] = []
    client.subscribe(0, (event) => events.push(event))
    await client.stateGoal(SAMPLE_GOAL)

    await vi.advanceTimersByTimeAsync(10 * 60_000)
    const waiting = foldEvents(await client.getSnapshot(), events)
    expect(pendingApprovals(waiting).map((approval) => approval.id)).toEqual([APPROVAL_ID])
    expect(waiting.tasks.find((task) => task.id === DELEGATED_TASK_ID)).toMatchObject({
      state: 'waiting',
      waitingOn: 'owner_approval',
    })
    expect(waiting.peerTasks).toEqual([])

    await expect(client.decideApproval('apr_unknown', 'approved', '')).rejects.toThrow()
    await client.decideApproval(APPROVAL_ID, 'approved', 'Approved.')
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    const done = foldEvents(await client.getSnapshot(), events)
    expect(rootTask(done)?.state).toBe('completed')
    expect(events.map((event) => event.seq)).toEqual(events.map((_, index) => index + 1))

    const tail: CrewEvent[] = []
    client.subscribe(events.length - 3, (event) => tail.push(event))
    expect(tail).toEqual(events.slice(-3))
  })

  it('emits nothing while paused', async () => {
    const client = createMockCrewClient()
    let count = 0
    client.subscribe(0, () => count++)
    await client.stateGoal(SAMPLE_GOAL)
    client.setPaused(true)
    const before = count
    await vi.advanceTimersByTimeAsync(60_000)
    expect(count).toBe(before)
    client.setPaused(false)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(count).toBeGreaterThan(before)
  })
})
