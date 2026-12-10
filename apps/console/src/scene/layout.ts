import { CurvePath, LineCurve3, QuadraticBezierCurve3, Vector3, type Curve } from 'three'
import type { Bot } from '../crew/types'
import type { Focus } from '../store'
import type { Block, Floor, Point } from './walk'

// The floor plan, in metres. x runs east, z runs towards the viewer, y is up.
// Deck A is the owner's office: one open room. Deck B is the paired Crew, reached over the walkway from the Crew Gateway.

export type { Point }

export const DECK_A = { x: 0, z: 0, w: 26, d: 16 }
export const DECK_B = { x: 19, z: -9.1, w: 8, d: 5.8 }
export const GROUND_Y = -0.36

/** The Chief plans at this table. Tasks leave from here and results come back to it. */
export const PLAN_TABLE: Point = [-7, 2.2]
export const CHIEF: Point = [-7, 0.25]
export const GATEWAY: Point = [11.5, 0.5]
/** The walkway leaves deck A through its east door and runs north to the open front of deck B. */
export const WALKWAY = { x: 16.8, door: 0.5, width: 1.9 }
export const PEER_CHIEF: Point = [17.2, -10.6]
export const PEER_GUEST: Point = [20.4, -9.3]

// Headings, in radians around the vertical axis. Zero faces south, towards the viewer.
export const SOUTH = 0
export const EAST = Math.PI / 2
export const NORTH = Math.PI
export const WEST = -Math.PI / 2

/** A desk stands this far south of whoever works at it. */
export const DESK_AHEAD = 1
export const DESK = { w: 1.6, d: 0.72 }

// shortcut: fixed desks for the scenario's Crew; switch to rows that grow the deck when a Crew has more bots.
// One row along the north wall. The bots the Crew already had sit at the ends, and the ones made for a goal in the middle.
export const AGENT_SLOTS: Point[] = [
  [-7.2, -5.4],
  [7.2, -5.4],
  [-3.6, -5.4],
  [0, -5.4],
  [3.6, -5.4],
]
const WORKFLOW_SLOTS: Point[] = [
  [4.2, 4.9],
  [4.2, 2.1],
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

export const SOFA: Block = { x: -12.3, z: 5.3, w: 0.95, d: 2.8 }
export const COFFEE_TABLE: Block = { x: -10.8, z: 5.3, w: 0.8, d: 1.3 }
export const COUNTER: Block = { x: -11, z: -7.5, w: 2.6, d: 0.6 }
export const SHELF: Block = { x: 10.6, z: -7.55, w: 2.8, d: 0.5 }
export const PEER_SHELF: Block = { x: 20.2, z: -11.6, w: 2.4, d: 0.45 }
export const PLANTS: Point[] = [
  [-12.4, 7.4],
  [-12.4, -2.4],
  [12.4, -7.4],
  [12.4, 7.4],
  [12.4, -3],
]
export const PEER_PLANT: Point = [22.3, -6.9]

// Soft floor areas. They mark a part of the open room without closing it off.
export const AGENT_AREA = { x: 0, z: -4.9, w: 18.6, d: 4.4 }
export const WORKFLOW_AREA = { x: 4.2, z: 4.2, w: 8.8, d: 6 }
export const LOUNGE_AREA = { x: -11.3, z: 5.3, w: 3.2, d: 4.2 }
export const GATEWAY_AREA = { x: 10.9, z: 0.5, w: 4, d: 4.8 }
export const CHIEF_AREA = { x: PLAN_TABLE[0], z: (PLAN_TABLE[1] + CHIEF[1]) / 2, radius: 2.9 }

const plant = ([x, z]: Point): Block => ({ x, z, w: 0.6, d: 0.6 })
/**
 * The room behind a desk for whoever works at it. Nobody else walks there, because a new bot appears at its seat,
 * and nobody should be passing right there at that moment. The bot itself steps in and out of it.
 */
export const seatRoom = ([x, z]: Point): Block => ({ x, z: z + 0.02, w: DESK.w, d: 1.24 })
/** A desk as the walkers know it: the desk itself, and the seat room behind it. */
const desk = (seat: Point): Block[] => [{ x: seat[0], z: seat[1] + DESK_AHEAD, w: DESK.w, d: DESK.d }, seatRoom(seat)]
/** A Workflow Bot is a machine with a belt in front of it. Both stay where they are. */
const machine = ([x, z]: Point): Block[] => [
  { x, z: z - 0.1, w: 1.75, d: 1.25 },
  { x, z: z + 0.95, w: 5.6, d: 0.75 },
]

/**
 * The floor between the Crew Gateway and the viewer. Nobody walks or stands there, so no bot hides the gate when it asks for an approval.
 * shortcut: placed for the overview and the network shot, which look from the south-west. Add a block per shot if one looks from elsewhere.
 */
const GATEWAY_VIEW: Block = { x: GATEWAY[0] - 1.1, z: GATEWAY[1] + 1.8, w: 2.4, d: 2.8 }

/**
 * Deck A as the walkers know it: its edges and everything that stands on it.
 * The place of a machine counts from the start, like a free desk: a new Workflow Bot appears there, and nobody should be walking through it then.
 */
export const OFFICE_FLOOR: Floor = {
  ...DECK_A,
  blocks: [
    { x: PLAN_TABLE[0], z: PLAN_TABLE[1], w: 1.9, d: 1.9 },
    { x: GATEWAY[0] + 0.2, z: GATEWAY[1], w: 0.5, d: 2.4 },
    GATEWAY_VIEW,
    SOFA,
    COFFEE_TABLE,
    COUNTER,
    SHELF,
    ...PLANTS.map(plant),
    ...AGENT_SLOTS.flatMap(desk),
    ...WORKFLOW_SLOTS.flatMap(machine),
  ],
}

export const PEER_FLOOR: Floor = { ...DECK_B, blocks: [...desk(PEER_GUEST), PEER_SHELF, plant(PEER_PLANT)] }

/** Places to stroll to when there is nothing to do. */
// They lie in every part of the room, so a stroll usually crosses from one area to another.
export const STROLL_SPOTS: Point[] = [
  [-11, -6.3],
  [-9.3, 5.3],
  [-11.6, 1],
  [10.6, -6.4],
  [-1.4, 0.4],
  [3.4, -1.4],
  [-2.6, 6.6],
  [10.6, 6.2],
  [7.9, 6.5],
  [-9.8, -2.2],
  [-6.4, 6.9],
]
export const PEER_STROLL_SPOTS: Point[] = [
  [16.2, -7.4],
  [18.4, -7.2],
  [22, -10.4],
  [18.2, -9.2],
  [16.1, -9.3],
]

export interface Stand {
  at: Point
  /** The heading to turn to there. */
  face: number
}

/** Where a visitor stands to talk to whoever works at `station`: across the desk, or beside the machine. */
export const visitSpot = (bot: Bot, [x, z]: Point): Stand =>
  bot.role === 'workflow' ? { at: [x - 1.6, z - 0.2], face: EAST } : { at: [x, z + DESK_AHEAD + 1.05], face: NORTH }

/**
 * Where a bot stands at the plan table to hand in its result.
 * shortcut: three sides, so a fourth bot shares one with the first; add a queue when more than three can report at once.
 */
export function reportSpot(index: number): Stand {
  const sides: Stand[] = [
    { at: [PLAN_TABLE[0] + 1.75, PLAN_TABLE[1] + 0.2], face: WEST },
    { at: [PLAN_TABLE[0] + 0.3, PLAN_TABLE[1] + 1.8], face: NORTH },
    { at: [PLAN_TABLE[0] - 1.75, PLAN_TABLE[1] + 0.3], face: EAST },
  ]
  return sides[index % sides.length]!
}

/**
 * Where the Chief waits while a delegation is out or at the door.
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
    [-1, 1].flatMap((sz) =>
      [0, height].map((y) => new Vector3(deck.x + (sx * deck.w) / 2, y, deck.z + (sz * deck.d) / 2)),
    ),
  )

const around = ([x, z]: Point, radius: number, height: number): Vector3[] =>
  [-1, 1].flatMap((sx) =>
    [-1, 1].flatMap((sz) => [0, height].map((y) => new Vector3(x + sx * radius, y, z + sz * radius))),
  )

export interface Shot {
  /** The points that must stay in view. */
  points: Vector3[]
  /** Degrees around the vertical axis. Negative puts the camera to the west of the subject. */
  azimuth: number
  /** Degrees above the floor. */
  elevation: number
}

/** Where the Crew's name is painted on the ground, in front of deck A. */
export const TITLE_Z = DECK_A.z + DECK_A.d / 2 + 2
export const TITLE_SIZE = 1.35

/** `subject` is where the focused bot works. A bot in focus comes to its desk, so the camera waits for it there. */
export function shotFor(focus: Focus, subject?: Point): Shot {
  if (focus.kind === 'bot' && subject) return { points: around(subject, 2.9, 3.2), azimuth: -28, elevation: 41 }
  if (focus.kind === 'network') {
    // The door, the Chief who waits next to it, and the office behind it: everyone who has a part in a delegation.
    return {
      points: [...around(GATEWAY, 2.2, 2.6), ...around(GATEWAY_SPOT.at, 1.2, 3.6), ...corners(DECK_B, 3.4)],
      azimuth: -32,
      elevation: 36,
    }
  }
  return {
    // The last point is the low corner of the lettering on the ground.
    points: [
      ...corners(DECK_A, 3),
      ...corners(DECK_B, 3.4),
      new Vector3(DECK_A.x - DECK_A.w / 2, GROUND_Y, TITLE_Z + 1.1),
    ],
    azimuth: -30,
    elevation: 37,
  }
}
