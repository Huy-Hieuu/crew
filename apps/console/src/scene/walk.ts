// How a bot gets across a floor: a path around the furniture, then steps along it.
// Plain numbers only, so it runs and tests without a scene.

export type Point = readonly [x: number, z: number]

/** A piece of furniture, by its centre and size. Nobody walks through it. */
export interface Block {
  x: number
  z: number
  w: number
  d: number
}

/** A room: its centre and size, and what stands in it. */
export interface Floor extends Block {
  blocks: readonly Block[]
}

export interface Walker {
  x: number
  z: number
  /** Radians around the vertical axis. Zero faces south, towards the viewer. */
  heading: number
  /** Metres per second right now. The legs follow this. */
  speed: number
  /** The corners still to pass. Empty when standing. */
  path: Point[]
  /** The heading to turn to once the path is walked. */
  face: number | null
}

/** The room a walker needs around its centre: half the shoulders of the Chief, who is the widest. */
export const BODY = 0.5
/** How close a straight line may pass furniture. A little under BODY, so it may brush a corner that the grid walks around. */
const CLEAR = BODY - 0.06
const CELL = 0.5
/** How far a walker may step across a block to a place inside it: the way in and out of a seat. */
const STEP_IN = 2

/** True when a walker can stand at this point: inside the room and clear of every block. */
export function isFree(floor: Floor, x: number, z: number, margin = BODY): boolean {
  if (Math.abs(x - floor.x) > floor.w / 2 - margin || Math.abs(z - floor.z) > floor.d / 2 - margin) return false
  return floor.blocks.every(
    (block) => Math.abs(x - block.x) > block.w / 2 + margin || Math.abs(z - block.z) > block.d / 2 + margin,
  )
}

function isClear(floor: Floor, from: Point, to: Point): boolean {
  const length = Math.hypot(to[0] - from[0], to[1] - from[1])
  const steps = Math.ceil(length / 0.15)
  for (let step = 1; step < steps; step++) {
    const t = step / steps
    if (!isFree(floor, from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t, CLEAR)) return false
  }
  return true
}

/**
 * The corners to walk from `from` to `to`, around the furniture. The start is left out and `to` comes last.
 * Null when there is no way through.
 * A* over a half-metre grid, then every corner that a straight line can skip is dropped.
 */
export function findPath(floor: Floor, from: Point, to: Point): Point[] | null {
  const cols = Math.ceil(floor.w / CELL)
  const rows = Math.ceil(floor.d / CELL)
  const west = floor.x - floor.w / 2
  const north = floor.z - floor.d / 2
  const centre = (cell: number): Point => [
    west + ((cell % cols) + 0.5) * CELL,
    north + (Math.floor(cell / cols) + 0.5) * CELL,
  ]
  const free = Array.from({ length: cols * rows }, (_, cell) => isFree(floor, ...centre(cell)))

  /**
   * The cells to use for a point, nearest first. A point a walker can stand at has one.
   * A seat is inside its desk's block, so it has several: the free cells around it, which are the ways in and out.
   */
  const cellsFor = (point: Point) => {
    const near: { cell: number; distance: number }[] = []
    for (let cell = 0; cell < free.length; cell++) {
      if (!free[cell]) continue
      const [x, z] = centre(cell)
      const distance = Math.hypot(x - point[0], z - point[1])
      if (distance <= STEP_IN) near.push({ cell, distance })
    }
    near.sort((a, b) => a.distance - b.distance)
    return (isFree(floor, point[0], point[1]) ? near.slice(0, 1) : near).map((entry) => entry.cell)
  }

  const steps = (cell: number, visit: (next: number, length: number) => void) => {
    const col = cell % cols
    const row = Math.floor(cell / cols)
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nextCol = col + dx
        const nextRow = row + dz
        if ((dx === 0 && dz === 0) || nextCol < 0 || nextCol >= cols || nextRow < 0 || nextRow >= rows) continue
        const next = nextRow * cols + nextCol
        // A diagonal step may not cut the corner of a block.
        if (free[next] && free[row * cols + nextCol] && free[nextRow * cols + col])
          visit(next, Math.hypot(dx, dz) * CELL)
      }
    }
  }

  // The nearest way out of `from` that leads to a way into `to`. The nearest cell alone may be a dead end.
  const goals = cellsFor(to)
  let start = -1
  let goal = -1
  for (const candidate of cellsFor(from)) {
    const reached = new Uint8Array(free.length)
    const todo = [candidate]
    reached[candidate] = 1
    while (todo.length > 0) {
      steps(todo.pop()!, (next) => {
        if (reached[next]) return
        reached[next] = 1
        todo.push(next)
      })
    }
    const way = goals.find((cell) => reached[cell])
    if (way === undefined) continue
    start = candidate
    goal = way
    break
  }
  if (start < 0) return null

  const cost = new Float32Array(free.length).fill(Infinity)
  const cameFrom = new Int32Array(free.length).fill(-1)
  const [goalX, goalZ] = centre(goal)
  const reach = (cell: number) => {
    const [x, z] = centre(cell)
    return Math.hypot(goalX - x, goalZ - z)
  }
  const open = new Set([start])
  cost[start] = 0

  while (open.size > 0) {
    let current = -1
    for (const cell of open)
      if (current < 0 || cost[cell]! + reach(cell) < cost[current]! + reach(current)) current = cell
    if (current === goal) break
    open.delete(current)
    steps(current, (next, length) => {
      const stepped = cost[current]! + length
      if (stepped < cost[next]!) {
        cost[next] = stepped
        cameFrom[next] = current
        open.add(next)
      }
    })
  }

  const corners: Point[] = [to]
  for (let cell = goal; cell >= 0; cell = cameFrom[cell]!) corners.unshift(centre(cell))
  corners.unshift(from)

  const path: Point[] = []
  let at = 0
  while (at < corners.length - 1) {
    let next = corners.length - 1
    while (next > at + 1 && !isClear(floor, corners[at]!, corners[next]!)) next--
    path.push(corners[next]!)
    at = next
  }
  return path
}

const ease = (from: number, to: number, rate: number, dt: number) => from + (to - from) * (1 - Math.exp(-rate * dt))

/** The shortest way round from one heading to another, between -PI and PI. */
const turnBetween = (from: number, to: number) =>
  ((((to - from + Math.PI) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)) - Math.PI

/**
 * Moves a walker one frame along its path, at up to `pace` metres per second.
 * It speeds up and slows down gently, and turns before it strides.
 * It does not look out for others: a walker only sets off on a path that is free for the whole trip.
 */
export function advance(walker: Walker, dt: number, pace: number): void {
  const next = walker.path[0]
  if (!next) {
    walker.speed = 0
    if (walker.face !== null) walker.heading += turnBetween(walker.heading, walker.face) * (1 - Math.exp(-6 * dt))
    return
  }

  const dx = next[0] - walker.x
  const dz = next[1] - walker.z
  const distance = Math.hypot(dx, dz)
  let left = distance
  for (let corner = 1; corner < walker.path.length; corner++) {
    left += Math.hypot(
      walker.path[corner]![0] - walker.path[corner - 1]![0],
      walker.path[corner]![1] - walker.path[corner - 1]![1],
    )
  }
  const off = Math.abs(turnBetween(walker.heading, Math.atan2(dx, dz)))
  walker.speed = ease(walker.speed, Math.min(pace, 0.3 + left * 1.8) * (off > 1.1 ? 0.3 : 1), 5, dt)

  const stride = walker.speed * dt
  if (stride >= distance) {
    walker.x = next[0]
    walker.z = next[1]
    walker.path.shift()
    return
  }

  walker.x += (dx / distance) * stride
  walker.z += (dz / distance) * stride
  walker.heading += turnBetween(walker.heading, Math.atan2(dx, dz)) * (1 - Math.exp(-9 * dt))
}
