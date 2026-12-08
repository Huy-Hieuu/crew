/** Below this width the panels move into a bottom drawer. Keep in step with the media query in styles.css. */
export const WIDE = 1080

/** How far a close-up fades out next to the panels and above the goal bar, in pixels. Keep in step with [data-closeup] in styles.css. */
const CLOSE_UP_FADE = 52

/**
 * The part of the window the HUD covers on each side, in pixels. The scene frames itself inside what is left.
 * A close-up shows the floor right up to the panels, so the scene fades out in a band next to them and nothing is cut by a panel.
 * With `closeUp` set that band counts as covered. Keep in step with --scrim-side and --scrim-bottom in styles.css.
 */
export function hudInsets(width: number, height: number, closeUp = false) {
  if (width < WIDE) return { left: 0, right: 0, top: 60, bottom: Math.max(428, Math.round(height * 0.5)) }
  const fade = closeUp ? CLOSE_UP_FADE : 0
  return { left: 372 + fade, right: 372 + fade, top: 72, bottom: 112 + fade }
}
