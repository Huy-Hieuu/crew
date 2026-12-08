// When the scene gives up sharpness for speed.

/** The frame rate the scene aims for. A faster display does not raise the bar. */
const TARGET = 60

/**
 * The reading of drei's performance monitor under which quality steps down, for a display of this refresh rate.
 * A display slower than the target cannot reach it, so there the scene only has to keep up with the display.
 * The monitor counts one frame too many in each quarter-second sample, so it reads 4 high:
 * on a 60 Hz display this is 50 real frames per second.
 */
export const declineBelow = (refreshRate: number) => (Math.min(refreshRate, TARGET) * 5) / 6 + 4

/**
 * The refresh rate of the display, timed over animation frames.
 * Run it before the scene draws: a slow scene delays frames too, and would read as a slow display.
 * drei's own figure cannot be used for this, because it is only the best frame rate the scene has reached.
 */
export function measureRefreshRate(frames = 12): Promise<number> {
  return new Promise((resolve) => {
    const stamps: number[] = []
    const tick = (now: number) => {
      stamps.push(now)
      if (stamps.length <= frames) {
        requestAnimationFrame(tick)
        return
      }
      const gaps = stamps.slice(1).map((stamp, index) => stamp - stamps[index]!)
      gaps.sort((a, b) => a - b)
      // The middle gap, so a frame that the page load held up does not count.
      resolve(1000 / gaps[gaps.length >> 1]!)
    }
    requestAnimationFrame(tick)
  })
}
