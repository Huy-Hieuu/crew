import { useSyncExternalStore } from 'react'

// Which page the Console shows lives in the address: ?view=tasks&task=<id>, so a reload shows the same page and task.

export type View = 'office' | 'tasks'

export interface Route {
  view: View
  /** The selected task on the task page. */
  task: string | null
  /** The Crew the task page reads. The local Crew server has the one Crew crew_local. */
  crew: string
}

export const DEFAULT_CREW = 'crew_local'

const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
  listeners.add(listener)
  window.addEventListener('popstate', listener)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('popstate', listener)
  }
}

export function useRoute(): Route {
  const search = useSyncExternalStore(subscribe, () => window.location.search)
  const params = new URLSearchParams(search)
  return {
    view: params.get('view') === 'tasks' ? 'tasks' : 'office',
    task: params.get('task') || null,
    crew: params.get('crew') || DEFAULT_CREW,
  }
}

/** The address of a page, keeping the other parameters. */
export function routeHref(change: Partial<Record<'view' | 'task', string | null>>): string {
  const params = new URLSearchParams(window.location.search)
  for (const [key, value] of Object.entries(change)) {
    if (value === null || (key === 'view' && value === 'office')) params.delete(key)
    else if (value !== undefined) params.set(key, value)
  }
  const search = params.toString()
  return `${window.location.pathname}${search ? `?${search}` : ''}${window.location.hash}`
}

/** Goes to another page or task as a new history entry, so Back returns. */
export function navigate(change: Partial<Record<'view' | 'task', string | null>>): void {
  window.history.pushState(null, '', routeHref(change))
  for (const listener of listeners) listener()
}
