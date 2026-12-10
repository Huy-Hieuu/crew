import { describe, expect, it } from 'vitest'
import { PLATE_GAP, settle, type Plate } from './plates'

/** A repeatable stand-in for Math.random. */
function seeded(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296
    return seed / 4294967296
  }
}

/** The pairs that overlap or sit closer than the gap, after the shifts are applied. */
function tooClose(plates: Plate[]): [Plate, Plate][] {
  const shifts = settle(plates)
  const moved = plates.map((plate, index) => ({ ...plate, y: plate.y + shifts[index]! }))
  return moved.flatMap((a, index) =>
    moved
      .slice(index + 1)
      .filter(
        (b) =>
          Math.abs(a.x - b.x) < (a.w + b.w) / 2 + PLATE_GAP && Math.abs(a.y - b.y) < (a.h + b.h) / 2 + PLATE_GAP - 0.01,
      )
      .map((b): [Plate, Plate] => [a, b]),
  )
}

describe('name plates', () => {
  it('leaves plates that are apart where they are', () => {
    expect(
      settle([
        { x: 100, y: 100, w: 90, h: 30 },
        { x: 300, y: 100, w: 90, h: 30 },
        { x: 100, y: 136, w: 90, h: 30 },
      ]),
    ).toEqual([0, 0, 0])
  })

  it('moves the later of two plates that meet, and moves it up', () => {
    const [first, second] = settle([
      { x: 100, y: 100, w: 90, h: 30 },
      { x: 150, y: 104, w: 120, h: 30 },
    ])
    expect(first).toBe(0)
    expect(second).toBe(-(4 + 30 + PLATE_GAP))
  })

  it('starts to make room before two plates touch, so one eases out of the way', () => {
    // The second plate comes in from the right, 4 pixels a step, at the height of the first.
    const shifts = Array.from({ length: 11 }, (_, step) => 240 - step * 4).map((x) =>
      Math.abs(
        settle([
          { x: 100, y: 100, w: 100, h: 30 },
          { x, y: 100, w: 100, h: 30 },
        ])[1]!,
      ),
    )
    expect(shifts[0]).toBe(0)
    expect(shifts.at(-1)).toBe(30 + PLATE_GAP)
    shifts.slice(1).forEach((shift, index) => {
      expect(shift).toBeGreaterThanOrEqual(shifts[index]!)
      expect(shift - shifts[index]!).toBeLessThan(12)
    })
  })

  it('keeps a plate on the side it was on while the other side is only a little nearer', () => {
    const first = { x: 100, y: 100, w: 100, h: 30 }
    // Ten pixels below the first: going down is nearer than going up, but not by much.
    const second = { x: 100, y: 110, w: 100, h: 30 }
    expect(settle([first, second])[1]).toBe(26)
    expect(settle([first, { ...second, shift: -40 }])[1]).toBe(-46)
  })

  it('never puts a plate above the top bar', () => {
    const plates = Array.from({ length: 5 }, () => ({ x: 500, y: 100, w: 140, h: 30 }))
    const shifts = settle(plates, 72)
    expect(tooClose(plates)).toEqual([])
    // The first keeps its place. There is no room above it, so the others stack below.
    expect(shifts).toEqual([0, 36, 72, 108, 144])
    plates.forEach((plate, index) => expect(plate.y + shifts[index]! - plate.h / 2).toBeGreaterThanOrEqual(72))
  })

  it('never leaves two plates overlapping, however crowded the screen is', () => {
    const random = seeded(11)
    for (let round = 0; round < 300; round++) {
      // Twelve plates in a small part of the screen: far more crowded than the office gets.
      const plates = Array.from({ length: 12 }, () => ({
        x: 400 + random() * 360,
        y: 300 + random() * 160,
        w: 80 + random() * 200,
        h: 30,
      }))
      expect(tooClose(plates)).toEqual([])
    }
  })

  it('stacks plates that all want the same place', () => {
    const plates = Array.from({ length: 6 }, () => ({ x: 500, y: 400, w: 140, h: 30 }))
    expect(tooClose(plates)).toEqual([])
    // Nearest free places first: up, down, up again.
    expect(settle(plates).slice(0, 4)).toEqual([0, -36, 36, -72])
  })
})
