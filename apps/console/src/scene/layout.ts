import { CurvePath, LineCurve3, QuadraticBezierCurve3, Vector3, type Curve } from 'three'
import type { Bot } from '../crew/types'
import type { Focus } from '../store'
import type { Block, Floor, Point } from './walk'

// The floor plan, in metres. x runs east, z runs towards the viewer, y is up.
// Deck A is the owner's office: one open room. Deck B is the paired Crew, reached over the walkway from the Crew Gateway.

export type { Point }

export const DECK_A = { x: 0, z: 0, w: 17, d: 11.5 }
export const DECK_B = { x: 12.9, z: -9.9, w: 6.6, d: 4.8 }
export const GROUND_Y = -0.36

/** The Chief plans at this table. Tasks leave from here and results come back to it. */
export const PLAN_TABLE: Point = [-4.4, 1]
export const CHIEF: Point = [-4.4, -0.95]
export const GATEWAY: Point = [7.3, 0.2]
/** The walkway leaves deck A through its east door and runs north to the open front of deck B. */
export const WALKWAY = { x: 10.6, door: 0.2, width: 1.7 }
export const PEER_CHIEF: Point = [11.6, -11.2]
export const PEER_GUEST: Point = [14, -9.9]

// Headings, in radians around the vertical axis. Zero faces south, towards the viewer.
export const SOUTH = 0
export const EAST = Math.PI / 2
export const NORTH = Math.PI
export const WEST = -Math.PI / 2

/** A desk stands this far south of whoever works at it. */
export const DESK_AHEAD = 1
export const DESK = { w: 1.6, d: 0.72 }

// shortcut: fixed desks for the scenario's Crew; switch to rows that grow the deck when a Crew has more bots.
export const AGENT_SLOTS: Point[] = [
  [-0.8, -3.6],
  [2.4, -3.6],
  [-4, -3.6],
  [5.6, -3.6],
]
const WORKFLOW_SLOTS: Point[] = [
  [2.6, 3],
  [2.6, 0.3],
]

/** Gives every bot its place to work, by role and in the order the Chief created them. */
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

// --- Furniture. The scene draws it and the walkers keep clear of it. ---

export const SOFA: Block = { x: -7.75, z: 3.3, w: 0.95, d: 2.6 }
export const COFFEE_TABLE: Block = { x: -6.3, z: 3.3, w: 0.8, d: 1.3 }
export const COUNTER: Block = { x: -7.1, z: -5.25, w: 2.4, d: 0.6 }
export const SHELF: Block = { x: 6.6, z: -5.3, w: 2.6, d: 0.5 }
export const PEER_SHELF: Block = { x: 13.4, z: -12, w: 2.2, d: 0.45 }
export const PLANTS: Point[] = [
  [-7.95, 5.2],
  [-8, -1.3],
  [8, -5.2],
  [8, 5.2],
]
export const PEER_PLANT: Point = [15.7, -8]

const plant = ([x, z]: Point): Block => ({ x, z, w: 0.6, d: 0.6 })
/** A desk together with the seat behind it. The seat is kept free, because a new bot appears there. */
const desk = ([x, z]: Point): Block => ({ x, z: z + 0.53, w: DESK.w, d: 1.66 })
/** A Workflow Bot is a machine with a belt in front of it. Both stay where they are. */
const machine = ([x, z]: Point): Block[] => [
  { x, z: z - 0.1, w: 1.75, d: 1.25 },
  { x, z: z + 0.95, w: 5.6, d: 0.75 },
]

/** Deck A as the walkers know it: its edges and everything that stands on it. */
export function officeFloor(bots: Bot[], stations: Map<string, Point>): Floor {
  const machines = bots.filter((bot) => bot.role === 'workflow').flatMap((bot) => machine(stations.get(bot.id)!))
  return {
    ...DECK_A,
    blocks: [
      { x: PLAN_TABLE[0], z: PLAN_TABLE[1], w: 1.9, d: 1.9 },
      { x: GATEWAY[0] + 0.2, z: GATEWAY[1], w: 0.5, d: 2.4 },
      SOFA,
      COFFEE_TABLE,
      COUNTER,
      SHELF,
      ...PLANTS.map(plant),
      ...AGENT_SLOTS.map(desk),
      ...machines,
    ],
  }
}

export const PEER_FLOOR: Floor = { ...DECK_B, blocks: [desk(PEER_GUEST), PEER_SHELF, plant(PEER_PLANT)] }

/** Places to stroll to when there is nothing to do. */
export const STROLL_SPOTS: Point[] = [
  [-5.2, 3.3],
  [-7.1, -4.3],
  [6.6, -4.5],
  [4.4, 1.6],
  [-1.6, 4.9],
  [6.4, 4.7],
  [0.2, -0.9],
  [-1.4, 1.7],
  [-7, 0.5],
]
export const PEER_STROLL_SPOTS: Point[] = [
  [10.7, -8.6],
  [12.5, -8.7],
  [15.5, -10.8],
  [13, -11],
]

export interface Stand {
  at: Point
  /** The heading to turn to there. */
  face: number
}

/** Where a visitor stands to talk to whoever works at `station`: across the desk, or beside the machine. */
export const visitSpot = (bot: Bot, [x, z]: Point): Stand =>
  bot.role === 'workflow' ? { at: [x - 1.6, z - 0.2], face: EAST } : { at: [x, z + DESK_AHEAD + 1.05], face: NORTH }

/** Where a bot stands at the plan table to hand in its result. Each bot has its own side. */
export function reportSpot(index: number): Stand {
  const sides: Stand[] = [
    { at: [PLAN_TABLE[0] + 1.75, PLAN_TABLE[1] + 0.2], face: WEST },
    { at: [PLAN_TABLE[0] + 0.3, PLAN_TABLE[1] + 1.8], face: NORTH },
    { at: [PLAN_TABLE[0] - 1.75, PLAN_TABLE[1] + 0.3], face: EAST },
  ]
  return sides[index % sides.length]!
}

/**
 * Where the Chief waits while a delegation is at the door.
 * Far enough to the side that the door and its name plate stay in view, and half turned to the door so the viewer still sees a face.
 */
export const GATEWAY_SPOT: Stand = { at: [GATEWAY[0] - 2.6, GATEWAY[1] - 1.5], face: 0.6 }

// --- Paths that tasks travel. ---

const FLOW_Y = 0.05
const onFloor = ([x, z]: Point) => new Vector3(x, FLOW_Y, z)

/** A gently bent path across the floor, for a task travelling between two places. */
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

/** The lane a task takes from the plan table to where a bot works. */
export const laneTo = (station: Point) => pathBetween(PLAN_TABLE, station)

/** The lane of a delegation: from the plan table to the Crew Gateway. */
export const gatewayLane = pathBetween(PLAN_TABLE, GATEWAY, 0.05)

/** The way out: from the Crew Gateway, along the walkway, to the guest bot of the paired Crew. */
export const peerPath = route([GATEWAY, [WALKWAY.x, WALKWAY.door], [WALKWAY.x, PEER_GUEST[1]], PEER_GUEST])

// --- Camera shots. ---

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
export const TITLE_Z = DECK_A.z + DECK_A.d / 2 + 1.5

/** `subject` is where the focused bot works. A bot in focus comes to its desk, so the camera waits for it there. */
export function shotFor(focus: Focus, subject?: Point): Shot {
  if (focus.kind === 'bot' && subject) return { points: around(subject, 2.9, 3.2), azimuth: -28, elevation: 41 }
  if (focus.kind === 'network') {
    return { points: [...around(GATEWAY, 2, 2.4), ...corners(DECK_B, 3)], azimuth: -32, elevation: 36 }
  }
  return {
    // The last point is the low corner of the lettering on the ground.
    points: [...corners(DECK_A, 3), ...corners(DECK_B, 3.2), new Vector3(DECK_A.x - DECK_A.w / 2, GROUND_Y, TITLE_Z + 0.8)],
    azimuth: -30,
    elevation: 37,
  }
}
