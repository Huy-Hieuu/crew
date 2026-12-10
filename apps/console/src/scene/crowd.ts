import { botActivity } from '../crew/reducer'
import type { Bot, CrewState } from '../crew/types'
import { peerStatus } from '../status'
import {
  GATEWAY_SPOT,
  OFFICE_FLOOR,
  PEER_CHIEF,
  PEER_FLOOR,
  PEER_GUEST,
  PEER_STROLL_SPOTS,
  SOUTH,
  STROLL_SPOTS,
  reportSpot,
  visitSpot,
  type Point,
  type Stand,
} from './layout'
import { BODY, advance, findPath, isFree, type Floor, type Walker } from './walk'

// Who walks where. Work happens at the desk; between tasks a bot strolls, and a hand-off is made in person.

/** Something a walker has to do. With nothing to do it strolls. */
export type Duty =
  /** Be at the desk. */
  | { kind: 'work' }
  /** Stay somewhere for as long as this lasts. */
  | { kind: 'hold'; stand: Stand }
  /** Go somewhere once and stay a moment. */
  | { kind: 'errand'; key: string; stand: Stand }

/** What the scene knows about one walker. */
export interface Role {
  id: string
  floor: Floor
  /** Where it works. */
  post: Point
  /** Places it may stroll to. */
  spots: readonly Point[]
  /** Most pressing first. The first one that is not a finished errand counts. */
  duties: readonly Duty[]
}

interface Member extends Role {
  walker: Walker
  /** What the walker is heading for, so a path is planned once per aim. */
  aim: string
  /** Seconds left before a strolling walker moves on, or before an errand counts as done. */
  rest: number
  /** Seconds left before a walker that found its way taken looks again. */
  wait: number
  /** Metres per second on the trip under way. */
  pace: number
  done: Set<string>
}

const BRISK = 1.9
const STROLL = 1.1
const ERRAND_STAY = 1.4
/** Two walkers on their way stay at least this far apart. A little over two bodies, because the trip is only tried out roughly. */
const TOUCH = 2 * BODY + 0.25
/** Whoever stands still is furniture of this size to the others, so they pass a body away. */
const STANDING = { w: 1.2, d: 1.2 }
const LOOK_AGAIN = 0.3
/** Strollers stop at least this far from each other, so two heads never look like one from the camera. */
const APART = 2.4

/** True while a delegation is at the door or out with the paired Crew. */
const delegating = (crew: CrewState) =>
  crew.tasks.some((task) => task.peerId !== null && (task.state === 'running' || task.state === 'waiting'))

/** The duties of a bot of the owner's Crew, read from what the Crew is doing. `order` counts the bots of its role. */
export function dutiesFor(
  bot: Bot,
  crew: CrewState,
  stations: Map<string, Point>,
  order: number,
  selected: boolean,
): Duty[] {
  // A bot the owner picked comes to its desk to be looked at. Its errands stay on the list, so they are not forgotten.
  const duties: Duty[] = selected ? [{ kind: 'work' }] : []

  if (bot.role === 'chief') {
    if (crew.chiefTurnActive) duties.push({ kind: 'work' })
    // The Chief waits next to the door until the delegation is settled.
    if (delegating(crew)) duties.push({ kind: 'hold', stand: GATEWAY_SPOT })
    // Each task that starts is handed over in person.
    for (const task of crew.tasks) {
      const assignee = crew.bots.find((candidate) => candidate.id === task.assigneeBotId)
      const station = assignee && stations.get(assignee.id)
      if (task.state === 'running' && assignee && assignee.role !== 'chief' && station) {
        duties.push({ kind: 'errand', key: `brief:${task.id}`, stand: visitSpot(assignee, station) })
      }
    }
    return duties
  }

  const { activity, task } = botActivity(crew, bot)
  if (activity === 'completed' && task)
    duties.push({ kind: 'errand', key: `report:${task.id}`, stand: reportSpot(order) })
  // At the desk only to work. With no task, or with one that still waits its turn, a bot strolls.
  else if (activity !== 'idle' && activity !== 'queued') duties.push({ kind: 'work' })
  return duties
}

export const PEER_CHIEF_ID = 'peer_chief'
export const PEER_GUEST_ID = 'peer_guest'

/**
 * Everyone who walks: the Chief and the Agent Bots of the owner's Crew, and the two bots of the paired Crew.
 * A Workflow Bot is a machine and stays where it is.
 */
export function rolesFor(crew: CrewState, stations: Map<string, Point>, selectedBotId: string | null): Role[] {
  let agents = 0
  // While a delegation is at the door, nobody strolls to that side of the office, so no bot stands between the owner and the gate.
  const spots = delegating(crew) ? STROLL_SPOTS.filter(([x]) => x < GATEWAY_SPOT.at[0] - 4) : STROLL_SPOTS
  const roles: Role[] = crew.bots
    .filter((bot) => bot.role !== 'workflow')
    .map((bot) => ({
      id: bot.id,
      floor: OFFICE_FLOOR,
      post: stations.get(bot.id)!,
      spots,
      duties: dutiesFor(bot, crew, stations, bot.role === 'agent' ? agents++ : 0, bot.id === selectedBotId),
    }))
  const peer = crew.peers[0]
  if (peer) {
    const guestWorks = peerStatus(crew, peer).activity === 'running'
    const peerRole = { floor: PEER_FLOOR, spots: PEER_STROLL_SPOTS }
    // While their bot works on the task, their Chief stands at its own post, so it never walks in front of that bot.
    const duties: Duty[] = guestWorks ? [{ kind: 'work' }] : []
    roles.push({ ...peerRole, id: PEER_CHIEF_ID, post: PEER_CHIEF, duties })
    roles.push({ ...peerRole, id: PEER_GUEST_ID, post: PEER_GUEST, duties })
  }
  return roles
}

// One scene, one crowd. It lives outside React because it changes every frame.
const crowd = new Map<string, Member>()

export const walkerOf = (id: string): Walker | undefined => crowd.get(id)?.walker

/** Brings the crowd in line with the roles: new walkers appear at their desks, and gone ones leave. */
export function syncCrowd(roles: readonly Role[], random: () => number = Math.random): void {
  const ids = new Set(roles.map((role) => role.id))
  for (const id of crowd.keys()) if (!ids.has(id)) crowd.delete(id)
  for (const role of roles) {
    const member = crowd.get(role.id)
    if (member) {
      Object.assign(member, role)
      // An errand is remembered only while it is still asked for, so a replayed goal is briefed again.
      for (const key of member.done) {
        if (!role.duties.some((duty) => duty.kind === 'errand' && duty.key === key)) member.done.delete(key)
      }
    } else {
      crowd.set(role.id, {
        ...role,
        walker: { x: role.post[0], z: role.post[1], heading: SOUTH, speed: 0, path: [], face: SOUTH },
        aim: '',
        rest: 2 + random() * 3,
        wait: 0,
        pace: STROLL,
        done: new Set(),
      })
    }
  }
}

const near = (a: Point, x: number, z: number, radius: number) => Math.hypot(a[0] - x, a[1] - z) < radius

/**
 * Sends a walker on its way, unless the way is taken. Then it stays as it is, looks again a little later, and returns false.
 * The way is planned around whoever stands still, and then walked on copies of whoever is walking.
 * So nobody has to step aside: a walker that would meet another one waits until that one has passed.
 */
function setOff(member: Member, stand: Stand, pace: number): boolean {
  const { walker, floor } = member
  const others = [...crowd.values()].filter((other) => other !== member && other.floor === floor)
  const standing = others
    .filter((other) => other.walker.path.length === 0)
    .map((other) => ({ ...STANDING, x: other.walker.x, z: other.walker.z }))
  const walking = others.filter((other) => other.walker.path.length > 0)
  const path = findPath({ ...floor, blocks: [...floor.blocks, ...standing] }, [walker.x, walker.z], stand.at)
  member.wait = LOOK_AGAIN
  if (!path) return false

  const mine = { ...walker, path: [...path] }
  const theirs = walking.map((other) => ({ ...other.walker, path: [...other.walker.path] }))
  // Walked until everyone has arrived, because one who walks on may still pass where this walker comes to stand.
  for (
    let frame = 0;
    frame < 40 * 30 && (mine.path.length > 0 || theirs.some((copy) => copy.path.length > 0));
    frame++
  ) {
    advance(mine, 1 / 30, pace)
    theirs.forEach((copy, index) => advance(copy, 1 / 30, walking[index]!.pace))
    if (theirs.some((copy) => Math.hypot(copy.x - mine.x, copy.z - mine.z) < TOUCH)) return false
  }
  walker.path = path
  walker.face = stand.face
  member.pace = pace
  return true
}

/**
 * A free place to stroll to: not where the walker stands, and not where someone else is or is going.
 * Of three such places it takes the one with the most room around it, so the Crew spreads over the office instead of gathering in a corner.
 */
function pickSpot(member: Member, random: () => number): Point | undefined {
  const others = [...crowd.values()].filter((other) => other !== member && other.floor === member.floor)
  /** The distance from a place to the nearest other walker, or to where that one is going. */
  const room = (spot: Point) =>
    Math.min(
      ...others
        .flatMap((other): Point[] => [[other.walker.x, other.walker.z], ...other.walker.path.slice(-1)])
        .map(([x, z]) => Math.hypot(spot[0] - x, spot[1] - z)),
    )
  const open = [...member.spots, member.post].filter(
    (spot) =>
      (spot === member.post || isFree(member.floor, spot[0], spot[1])) &&
      !near(spot, member.walker.x, member.walker.z, 1.5) &&
      room(spot) >= APART,
  )
  if (open.length === 0) return undefined
  const picks = [0, 1, 2].map(() => open[Math.floor(random() * open.length)]!)
  return picks.reduce((best, spot) => (room(spot) > room(best) ? spot : best))
}

/**
 * Moves everyone one frame. With `still` set nobody walks: each walker simply is where its duty puts it.
 */
export function stepCrowd(dt: number, still: boolean, random: () => number = Math.random): void {
  for (const member of crowd.values()) {
    const { walker } = member
    const duty = member.duties.find((candidate) => candidate.kind !== 'errand' || !member.done.has(candidate.key))
    const stand: Stand | null = !duty ? null : duty.kind === 'work' ? { at: member.post, face: SOUTH } : duty.stand

    if (still) {
      const { at, face } = stand ?? { at: member.post, face: SOUTH }
      Object.assign(walker, { x: at[0], z: at[1], heading: face, speed: 0, path: [], face })
      if (duty?.kind === 'errand') member.done.add(duty.key)
      member.aim = ''
      continue
    }

    const arrived = walker.path.length === 0
    member.wait -= dt
    if (duty && stand) {
      const aim = duty.kind === 'errand' ? duty.key : `${duty.kind} ${stand.at.join()}`
      if (member.aim !== aim) {
        // Until the way is free, the walker goes on with what it was doing.
        if (member.wait <= 0 && setOff(member, stand, BRISK)) {
          member.aim = aim
          member.rest = ERRAND_STAY
        }
      } else if (duty.kind === 'errand' && arrived) {
        member.rest -= dt
        if (member.rest <= 0) member.done.add(duty.key)
      }
    } else {
      if (member.aim !== 'stroll') {
        member.aim = 'stroll'
        member.rest = 1 + random() * 2.5
      }
      if (arrived) {
        member.rest -= dt
        if (member.rest <= 0 && member.wait <= 0) {
          const spot = pickSpot(member, random)
          // Turn towards the room on arrival, so the viewer sees a face and not a back.
          if (spot && setOff(member, { at: spot, face: (random() - 0.5) * 1.6 }, STROLL)) member.rest = 3 + random() * 5
        }
      }
    }

    advance(walker, dt, member.pace)
  }
}
