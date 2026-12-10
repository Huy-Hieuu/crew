// Where name plates go when their bots stand close. Plain numbers only, so it tests without a scene.

/** A name plate on the screen: its centre and size, in pixels. */
export interface Plate {
  x: number
  y: number
  w: number
  h: number
  /** How far it was moved the last time: up is negative. It stays on that side while it can. */
  shift?: number
}

/** The room kept between two plates. */
export const PLATE_GAP = 6
/** How far apart sideways two plates start to make room for each other, so one eases out of the way and does not jump. */
const PLATE_EASE = 24

/**
 * The vertical shift of each plate, so that no two overlap or come closer than the gap.
 * An earlier plate keeps its place. A later one takes the free place nearest to where it wants to be,
 * and rather goes up than down, because its own bot is below it.
 * No plate goes above `top`: that is where the top bar of the HUD is. A plate is expected to start below it.
 * The shifts are applied as they are, every frame: a plate that slid to its place over time would overlap on the way.
 */
export function settle(plates: readonly Plate[], top = -Infinity): number[] {
  const placed: Plate[] = []
  return plates.map((plate) => {
    // How far apart, up and down, this plate and another have to be. It grows as they close in sideways and is whole once they would touch.
    const reach = (other: Plate) => {
      const near = ((plate.w + other.w) / 2 + PLATE_GAP + PLATE_EASE - Math.abs(plate.x - other.x)) / PLATE_EASE
      return ((plate.h + other.h) / 2 + PLATE_GAP) * Math.min(1, near)
    }
    // Only a plate in the same column can be in the way, however far this one moves up or down.
    const column = placed.filter((other) => reach(other) > 0)
    const free = (y: number) =>
      y - plate.h / 2 >= top && column.every((other) => Math.abs(y - other.y) > reach(other) - 0.001)
    // Right above or right below one of them. The place below the lowest is always free, so there is always one.
    const places = [plate.y, ...column.flatMap((other) => [other.y - reach(other), other.y + reach(other)])].filter(
      free,
    )
    // Changing sides costs double, so a plate between two places that are about as good does not flicker from one to the other.
    const turn = (y: number) => ((y - plate.y) * (plate.shift ?? 0) < 0 ? 2 : 1)
    const cost = (y: number) => Math.abs(y - plate.y) * (y > plate.y ? 1.5 : 1) * turn(y)
    const y = places.reduce((best, place) => (cost(place) < cost(best) ? place : best))
    placed.push({ ...plate, y })
    return y - plate.y
  })
}
