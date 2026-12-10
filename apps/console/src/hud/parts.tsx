import type { Activity } from '../crew/reducer'
import type { Status } from '../status'
import { activityColor } from '../theme'

const line = {
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.8,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
} as const

// One shape per state, so a state reads without its colour: ring, ring with a dot, play, pause, check, cross, turn.
const shape: Record<Activity, React.ReactNode> = {
  idle: <circle cx="6" cy="6" r="3.6" {...line} />,
  queued: (
    <>
      <circle cx="6" cy="6" r="3.6" {...line} />
      <circle cx="6" cy="6" r="1.3" fill="currentColor" />
    </>
  ),
  running: <path d="M3.6 2.2 10.2 6 3.6 9.8Z" fill="currentColor" />,
  waiting: <path d="M4 2.6v6.8M8 2.6v6.8" {...line} strokeWidth={2.2} />,
  completed: <path d="M2.4 6.4 4.9 8.9 9.7 3.3" {...line} />,
  failed: <path d="M3 3l6 6M9 3l-6 6" {...line} />,
  recovering: <path d="M9.6 6a3.6 3.6 0 1 1-1.3-2.8M8.6 1.4v2.2H6.4" {...line} strokeWidth={1.6} />,
}

/** The icon of a state, in the colour of that state. */
export function StateIcon({ activity }: { activity: Activity }) {
  return (
    <svg className="icon" viewBox="0 0 12 12" aria-hidden="true" style={{ color: activityColor[activity] }}>
      {shape[activity]}
    </svg>
  )
}

/** A state as its icon plus its word, so colour is never the only signal. */
export function StateTag({ status }: { status: Status }) {
  return (
    <span className="state" style={{ color: activityColor[status.activity] }}>
      <StateIcon activity={status.activity} />
      {status.text}
    </span>
  )
}
