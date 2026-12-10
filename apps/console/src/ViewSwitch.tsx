import type { MouseEvent } from 'react'
import { navigate, routeHref, type View } from './route'

const VIEWS: { id: View; label: string }[] = [
  { id: 'office', label: 'Office' },
  { id: 'tasks', label: 'Tasks' },
]

/** Switches between the office and the task page. Links, so a page can also open in a new tab. */
export function ViewSwitch({ view }: { view: View }) {
  const go = (event: MouseEvent, next: View) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
    event.preventDefault()
    if (next !== view) navigate({ view: next })
  }
  return (
    <nav className="views" aria-label="Pages">
      {VIEWS.map((item) => (
        <a
          key={item.id}
          href={routeHref({ view: item.id })}
          aria-current={item.id === view ? 'page' : undefined}
          onClick={(event) => go(event, item.id)}
        >
          {item.label}
        </a>
      ))}
    </nav>
  )
}
