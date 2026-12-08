import { CurvePath, LineCurve3, QuadraticBezierCurve3, Vector3, type Curve } from 'three'
import type { Bot } from '../crew/types'
import type { Focus } from '../store'

// The floor plan, in metres. x runs east, z runs towards the viewer, y is up.
// Deck A is the owner's office. Deck B is the paired Crew, reached over the walkway from the Crew Gateway.

export type Point = readonly [x: number, z: number]

export const DECK_A = { x: 0, z: 0, w: 13.4, d: 9.6 }
export const DECK_B = { x: 9.6, z: -9.7, w: 7.4, d: 5.6 }
export const GROUND_Y = -0.36

export const CHIEF: Point = [-4.7, -0.9]
export const PLAN_TABLE: Point = [-4.3, 1.9]
export const GATEWAY: Point = [5.3, 0]
/** The walkway leaves deck A through its east door and runs north to the open front of deck B. */
export const WALKWAY = { x: 7.8, door: 0, width: 1.7 }
export const PEER_CHIEF: Point = [7.9, -10.9]
export const PEER_GUEST: Point = [11.2, -9.5]

/** The camera sits to the south-west, so everyone on the floor turns that way. */
export const FACING = -0.5

// shortcut: fixed stations for the scenario's Crew; switch to a grid that grows the deck when a Crew has more bots.
const AGENT_SLOTS: Point[] = [
  [-0.3, -2.75],
  [3.4, -2.75],
]
const WORKFLOW_SLOTS: Point[] = [
  [1.5, 2.6],
  [4.4, 2.6],
]

/** Gives every bot a station, by role and in the order the Chief created them. */
export function stationsFor(bots: Bot[]): Map<string, Point> {
  const stations = new Map<string, Point>()
  let agents = 0
  let workflows = 0
  for (const bot of bots) {
    if (bot.role === 'chief') stations.set(bot.id, CHIEF)
    else if (bot.role === 'agent') stations.set(bot.id, AGENT_SLOTS[agents++ % AGENT_SLOTS.length]!)
    else stations.set(bot.id, WORKFLOW_SLOTS[workflows++ % WORKFLOW_SLOTS.length]!)
  }
  return stations
}

const FLOW_Y = 0.05
const onFloor = ([x, z]: Point) => new Vector3(x, FLOW_Y, z)

/** A gently bent path across the floor, for a task travelling between two stations. */
export function pathBetween(from: Point, to: Point, bend = 0.16): Curve<Vector3> {
  const a = onFloor(from)
  const b = onFloor(to)
  const mid = a.clone().lerp(b, 0.5)
  const side = new Vector3(b.z - a.z, 0, a.x - b.x).multiplyScalar(bend)
  return new QuadraticBezierCurve3(a, mid.add(side), b)
}

/** A path through the given corners, with each corner rounded. */
function route(points: Point[], radius = 0.9): Curve<Vector3> {
  const path = new CurvePath<Vector3>()
  const corners = points.map(onFloor)
  let from = corners[0]!
  for (let index = 1; index < corners.length - 1; index++) {
    const corner = corners[index]!
    const enter = corner.clone().add(from.clone().sub(corner).setLength(radius))
    const leave = corner.clone().add(corners[index + 1]!.clone().sub(corner).setLength(radius))
    path.add(new LineCurve3(from, enter))
    path.add(new QuadraticBezierCurve3(enter, corner, leave))
    from = leave
  }
  path.add(new LineCurve3(from, corners.at(-1)!))
  return path
}

/** The way out: from the Crew Gateway, along the walkway, to the guest bot of the paired Crew. */
export const peerPath = route([GATEWAY, [WALKWAY.x, WALKWAY.door], [WALKWAY.x, PEER_GUEST[1]], PEER_GUEST])

const corners = (deck: typeof DECK_A, height: number): Vector3[] =>
  [-1, 1].flatMap((sx) =>
    [-1, 1].flatMap((sz) => [0, height].map((y) => new Vector3(deck.x + (sx * deck.w) / 2, y, deck.z + (sz * deck.d) / 2))),
  )

const around = ([x, z]: Point, radius: number, height: number): Vector3[] =>
  [-1, 1].flatMap((sx) => [-1, 1].flatMap((sz) => [0, height].map((y) => new Vector3(x + sx * radius, y, z + sz * radius))))

export interface Shot {
  /** The points that must stay in view. */
  points: Vector3[]
  /** Degrees around the vertical axis. Negative puts the camera to the west of the subject. */
  azimuth: number
  /** Degrees above the floor. */
  elevation: number
}

/** Where the Crew's name is painted on the ground, in front of deck A. */
export const TITLE_Z = DECK_A.z + DECK_A.d / 2 + 2.3

export function shotFor(focus: Focus, stations: Map<string, Point>): Shot {
  switch (focus.kind) {
    case 'bot': {
      const station = stations.get(focus.id)
      if (station) return { points: around(station, 2.9, 3.2), azimuth: -28, elevation: 41 }
      break
    }
    case 'network':
      return { points: [...around(GATEWAY, 1.8, 2.4), ...corners(DECK_B, 3)], azimuth: -32, elevation: 36 }
    case 'overview':
  }
  return {
    points: [...corners(DECK_A, 3), ...corners(DECK_B, 3.2), onFloor([DECK_A.x - DECK_A.w / 2, TITLE_Z + 1.2])],
    azimuth: -30,
    elevation: 37,
  }
}
