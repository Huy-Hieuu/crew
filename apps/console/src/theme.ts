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
