export interface Backoff {
  baseMs: number
  capMs: number
}

export const DEFAULT_BACKOFF: Backoff = { baseMs: 1_000, capMs: 60_000 }

// Exponential delay for the given attempt (1-based), capped, with jitter over its upper half.
// The lower bound of attempt n+1 is the upper bound of attempt n, so delays never shrink below the cap.
export function backoffDelay(attempt: number, b: Backoff, random: () => number = Math.random): number {
  const full = Math.min(b.capMs, b.baseMs * 2 ** Math.max(0, attempt - 1))
  return Math.round(full / 2 + (random() * full) / 2)
}
