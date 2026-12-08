import type { Status } from '../status'
import { activityColor } from '../theme'

/** A state as a coloured dot plus its word, so colour is never the only signal. */
export function StateTag({ status }: { status: Status }) {
  const color = activityColor[status.activity]
  return (
    <span className="state" style={{ color }}>
      <span className="dot" style={{ background: color }} />
      {status.text}
    </span>
  )
}
