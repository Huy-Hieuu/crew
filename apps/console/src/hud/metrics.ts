/** Below this width the panels move into a bottom drawer. Keep in step with the media query in styles.css. */
export const WIDE = 1080

/** The part of the window the HUD covers on each side, in pixels. The scene frames itself inside what is left. */
export function hudInsets(width: number, height: number) {
  return width >= WIDE
    ? { left: 372, right: 372, top: 72, bottom: 112 }
    : { left: 0, right: 0, top: 60, bottom: Math.max(428, Math.round(height * 0.5)) }
}
