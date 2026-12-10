import type { Activity } from './crew/reducer'

// One palette for the scene and the HUD. The CSS custom properties in styles.css mirror these values.
// A graphite table, a warm stone office on it, and brass as the one accent. Nothing here is fully saturated.
export const palette = {
  backdrop: '#1c1f25',
  ground: '#262a31',
  floor: '#e6dfd2',
  wall: '#f5f1e9',
  ink: '#23262d',
  wood: '#c8ab82',
  brass: '#d8ba84',
  denim: '#5f81ad',
  ochre: '#c6a05a',
  plum: '#86688c',
  leaf: '#6f9b7c',
  slate: '#8a97a6',
  // Soft floor areas.
  stone: '#d8d0c2',
  mist: '#cdd4dc',
  sand: '#dbcdb6',
  sage: '#cbd2c6',
  mauve: '#ddd0d7',
  white: '#ffffff',
} as const

// Light enough to read on the dark HUD, and apart in lightness as well as hue.
// Every state also has its own icon and its word, so colour is never the only signal.
export const activityColor: Record<Activity, string> = {
  idle: '#8c93a1',
  queued: '#b5bcc9',
  running: '#5cb3e8',
  waiting: '#f0a03c',
  completed: '#45c49a',
  failed: '#f06a52',
  recovering: '#b99cff',
}

export const activityLabel: Record<Activity, string> = {
  idle: 'standing by',
  queued: 'queued',
  running: 'running',
  waiting: 'waiting',
  completed: 'completed',
  failed: 'failed',
  recovering: 'recovering',
}

// The ring under a station has a shape per state, so it reads without its colour:
// whole when nothing moves, one open arc for work, two for a new attempt, four dashes for a wait, three for a failure.
// `drawn` is the share of each arc that is drawn, and `inner` the inner radius against an outer radius of 0.93.
export const activityRing: Record<Activity, { arcs: number; drawn: number; inner: number }> = {
  idle: { arcs: 1, drawn: 1, inner: 0.87 },
  queued: { arcs: 1, drawn: 1, inner: 0.84 },
  completed: { arcs: 1, drawn: 1, inner: 0.78 },
  running: { arcs: 1, drawn: 0.72, inner: 0.8 },
  recovering: { arcs: 2, drawn: 0.7, inner: 0.8 },
  waiting: { arcs: 4, drawn: 0.6, inner: 0.8 },
  failed: { arcs: 3, drawn: 0.78, inner: 0.8 },
}
