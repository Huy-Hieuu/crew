import { createContext, useSyncExternalStore } from 'react'

/** True when the viewer asked for less motion. The scene then changes state without animating. */
export const ReducedMotion = createContext(false)

const query = '(prefers-reduced-motion: reduce)'

export const useReducedMotion = () =>
  useSyncExternalStore(
    (notify) => {
      const media = window.matchMedia(query)
      media.addEventListener('change', notify)
      return () => media.removeEventListener('change', notify)
    },
    () => window.matchMedia(query).matches,
  )
