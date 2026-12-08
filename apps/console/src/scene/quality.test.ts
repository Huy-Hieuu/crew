import { describe, expect, it } from 'vitest'
import { declineBelow } from './quality'

// The monitor reads 4 frames per second high, so these bounds are 50, 25, 40 and 50 real frames per second.
describe('the frame rate under which quality steps down', () => {
  it('is five sixths of the target on a display that can reach it', () => {
    expect(declineBelow(60)).toBe(54)
  })

  it('follows a slower display, so a scene that keeps up with it stays sharp', () => {
    expect(declineBelow(30)).toBe(29)
    expect(declineBelow(48)).toBe(44)
    // A 30 Hz display at full speed reads about 34, and a 48 Hz one about 52.
    expect(34).toBeGreaterThan(declineBelow(30))
    expect(52).toBeGreaterThan(declineBelow(48))
  })

  it('does not ask more of a faster display', () => {
    expect(declineBelow(120)).toBe(54)
  })
})
