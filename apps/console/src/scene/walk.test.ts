import { describe, expect, it } from 'vitest'
import type { ApprovalDecision } from '../crew/client'
import { play, playBeats } from '../crew/play'
import { applyEvent, foldEvents, pendingApprovals } from '../crew/reducer'
import { CHIEF_ID, initialSnapshot } from '../crew/scenario'
import type { CrewState } from '../crew/types'
import { PEER_CHIEF_ID, PEER_GUEST_ID, rolesFor, stepCrowd, syncCrowd, walkerOf, type Role } from './crowd'
import {
  AGENT_SLOTS,
  GATEWAY_SPOT,
  OFFICE_FLOOR as office,
  PEER_CHIEF,
  PEER_FLOOR,
  PEER_GUEST,
  PEER_STROLL_SPOTS,
  STROLL_SPOTS,
  reportSpot,
  seatRoom,
  stationsFor,
  visitSpot,
} from './layout'
import { BODY, advance, findPath, isFree, type Floor, type Point, type Walker } from './walk'

const FRAME = 1 / 60

/** A repeatable stand-in for Math.random. */
function seeded(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296
    return seed / 4294967296
  }
}

const finished = foldEvents(initialSnapshot(), play('approved'))
const stations = stationsFor(finished.bots)
const scout = finished.bots.find((bot) => bot.name === 'Scout')!

describe('the floor plan', () => {
  const others = finished.bots.filter((bot) => bot.role !== 'chief')
  const posts = finished.bots.filter((bot) => bot.role !== 'workflow').map((bot) => stations.get(bot.id)!)
  const places: Point[] = [
    ...STROLL_SPOTS,
    ...others.map((bot) => visitSpot(bot, stations.get(bot.id)!).at),
    ...[0, 1, 2].map((index) => reportSpot(index).at),
    GATEWAY_SPOT.at,
  ]

  it('keeps every place a walker is sent to clear of the furniture', () => {
    expect(places.filter(([x, z]) => !isFree(office, x, z))).toEqual([])
    expect([PEER_CHIEF, ...PEER_STROLL_SPOTS].filter(([x, z]) => !isFree(PEER_FLOOR, x, z))).toEqual([])
  })

  it('keeps those places a body apart, so nobody is sent to stand in a stroller', () => {
    const crowded = places.flatMap((a, index) =>
      places.slice(index + 1).flatMap((b) => (Math.hypot(a[0] - b[0], a[1] - b[1]) > 2 * BODY ? [] : [[a, b]])),
    )
    expect(crowded).toEqual([])
  })

  it('has a way from the Crew Gateway to every such place, and to every seat', () => {
    expect([...places, ...posts].filter((place) => !findPath(office, GATEWAY_SPOT.at, place))).toEqual([])
    expect([PEER_GUEST, ...PEER_STROLL_SPOTS].filter((place) => !findPath(PEER_FLOOR, PEER_CHIEF, place))).toEqual([])
  })
})

describe('a walk', () => {
  it('goes around a desk and arrives', () => {
    // From in front of Scout's desk to the place behind it.
    const post = stations.get(scout.id)!
    const from = visitSpot(scout, post).at
    const walker: Walker = {
      x: from[0],
      z: from[1],
      heading: 0,
      speed: 0,
      path: findPath(office, from, post)!,
      face: null,
    }
    expect(walker.path.length).toBeGreaterThan(1)

    let frames = 0
    let inFurniture = 0
    while (walker.path.length > 0 && frames++ < 20 * 60) {
      advance(walker, FRAME, 1.75)
      // The last step is into the seat, which belongs to the desk.
      if (walker.path.length > 1 && !isFree(office, walker.x, walker.z, BODY - 0.11)) inFurniture++
    }
    expect(inFurniture).toBe(0)
    expect([walker.x, walker.z]).toEqual([...post])
  })

  it('finds no way into a place that is walled off', () => {
    const wall = { x: 0, z: 0, w: 0.4, d: 8 }
    expect(findPath({ x: 0, z: 0, w: 12, d: 8, blocks: [wall] }, [-4, 0], [4, 0])).toBeNull()
  })

  it('has a walker wait for one that comes the other way, instead of walking into it', () => {
    // Two walkers whose ways cross in the middle of an empty room.
    const room: Floor = { x: 0, z: 0, w: 12, d: 8, blocks: [] }
    const to = (x: number): Role['duties'] => [{ kind: 'hold', stand: { at: [x, 1.5], face: 0 } }]
    syncCrowd([])
    syncCrowd([
      { id: 'first', floor: room, post: [-4, 0], spots: [], duties: to(4) },
      { id: 'second', floor: room, post: [4, 0], spots: [], duties: to(-4) },
    ])
    const first = walkerOf('first')!
    const second = walkerOf('second')!
    let closest = Infinity
    for (let frame = 0; frame < 20 * 60; frame++) {
      stepCrowd(FRAME, false)
      closest = Math.min(closest, Math.hypot(first.x - second.x, first.z - second.z))
      // A second in, the first is on its way and the second still waits.
      if (frame === 60) expect([first.speed > 1, second.x]).toEqual([true, 4])
    }
    expect(closest).toBeGreaterThan(2 * BODY)
    expect([first.x, first.z, second.x, second.z]).toEqual([4, 1.5, -4, 1.5])
  })
})

const seats: Point[] = [...AGENT_SLOTS, PEER_GUEST]
/** Plays the scenario with everyone walking, one frame at a time, and reports what went wrong on the way. */
function walkThrough(decision: ApprovalDecision, at: { [moment: string]: (crew: CrewState) => void } = {}, seed = 7) {
  const random = seeded(seed)
  let crew = initialSnapshot()
  let inFurniture = 0
  let closest = Infinity
  const sync = () => syncCrowd(rolesFor(crew, stationsFor(crew.bots), null), random)
  const frames = (seconds: number) => {
    for (let frame = 0; frame < seconds * 60; frame++) {
      stepCrowd(FRAME, false, random)
      const mine = crew.bots.flatMap((bot) => walkerOf(bot.id) ?? [])
      const theirs = [PEER_CHIEF_ID, PEER_GUEST_ID].flatMap((id) => walkerOf(id) ?? [])
      for (const [walkers, room] of [
        [mine, office],
        [theirs, PEER_FLOOR],
      ] as const) {
        walkers.forEach((walker, index) => {
          // The room behind a desk belongs to whoever works there, so a walker at a seat or stepping in or out of one is not counted.
          const atSeat = seats.some((seat) => !isFree({ ...room, blocks: [seatRoom(seat)] }, walker.x, walker.z, BODY))
          if (!atSeat && !isFree(room, walker.x, walker.z, BODY - 0.11)) inFurniture++
          for (const other of walkers.slice(index + 1)) {
            closest = Math.min(closest, Math.hypot(walker.x - other.x, walker.z - other.z))
          }
        })
      }
    }
  }

  syncCrowd([])
  sync()
  for (const beat of playBeats(decision)) {
    if (beat.afterGate) {
      // The owner takes a moment to decide.
      frames(8)
      at.approval?.(crew)
    }
    frames(beat.wait / 1000)
    if (beat.event.type === 'peer.result_received') at.delegation?.(crew)
    crew = applyEvent(crew, beat.event)
    sync()
  }
  frames(30)
  return { inFurniture, closest }
}

const near = (id: string, [x, z]: Point) => {
  const walker = walkerOf(id)!
  return Math.hypot(walker.x - x, walker.z - z) < 0.05 && walker.path.length === 0
}

describe('the crowd', () => {
  it('walks through the whole scenario without entering furniture or each other', () => {
    // Where a stroll goes is chance, so several runs are walked.
    const wrong: string[] = []
    for (let seed = 1; seed <= 24; seed++) {
      for (const decision of ['approved', 'denied'] as const) {
        const { inFurniture, closest } = walkThrough(decision, {}, seed)
        if (inFurniture > 0 || closest <= 2 * BODY) {
          wrong.push(`seed ${seed}, ${decision}: ${inFurniture} frames in furniture, closest ${closest.toFixed(2)} m`)
        }
      }
    }
    expect(wrong).toEqual([])
    // 48 walks of a minute each, frame by frame: slow on a small CI machine.
  }, 60_000)

  it('has the Chief wait at the Crew Gateway for the approval, and the guest bot work at its desk', () => {
    const seen: string[] = []
    walkThrough('approved', {
      approval(crew) {
        expect(pendingApprovals(crew)).toHaveLength(1)
        expect(near(CHIEF_ID, GATEWAY_SPOT.at)).toBe(true)
        seen.push('approval')
      },
      delegation() {
        expect(near(PEER_GUEST_ID, PEER_GUEST)).toBe(true)
        // Their Chief is at its own post, not in front of the bot that works.
        expect(near(PEER_CHIEF_ID, PEER_CHIEF)).toBe(true)
        // The task is out with the paired Crew, and the Chief still waits at the door for the result.
        expect(near(CHIEF_ID, GATEWAY_SPOT.at)).toBe(true)
        seen.push('delegation')
      },
    })
    expect(seen).toEqual(['approval', 'delegation'])
    // The result came back, so the Chief went on.
    expect(near(CHIEF_ID, GATEWAY_SPOT.at)).toBe(false)
  })

  it('keeps the others away from the door while a delegation is there', () => {
    const events = play('approved')
    const asking = foldEvents(
      initialSnapshot(),
      events.slice(
        0,
        events.findIndex((event) => event.type === 'approval.decided'),
      ),
    )
    const spotsOf = (crew: CrewState) =>
      rolesFor(crew, stationsFor(crew.bots), null).find((role) => role.id === scout.id)!.spots
    expect(spotsOf(asking).length).toBeGreaterThan(4)
    expect(spotsOf(asking).filter(([x]) => x > GATEWAY_SPOT.at[0] - 4)).toEqual([])
    expect(spotsOf(finished)).toBe(STROLL_SPOTS)
  })

  it('puts everyone in place at once when motion is reduced', () => {
    const waiting = play('approved')
    const crew = foldEvents(
      initialSnapshot(),
      waiting.slice(
        0,
        waiting.findIndex((event) => event.type === 'approval.decided'),
      ),
    )
    syncCrowd([])
    syncCrowd(rolesFor(crew, stations, null))
    stepCrowd(FRAME, true)
    expect(walkerOf(CHIEF_ID)).toMatchObject({ x: GATEWAY_SPOT.at[0], z: GATEWAY_SPOT.at[1], speed: 0, path: [] })
    // Scout finished, so it stands at the plan table with its result, on the side it has as the third Agent Bot.
    const side = reportSpot(crew.bots.filter((bot) => bot.role === 'agent').indexOf(scout)).at
    expect(walkerOf(scout.id)).toMatchObject({ x: side[0], z: side[1] })
  })
})
