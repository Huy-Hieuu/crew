import type { Activity } from './crew/reducer'

// One palette for the scene and the HUD. The CSS custom properties in styles.css mirror these values.
export const palette = {
  cobalt: '#2443cc',
  cobaltDeep: '#1b34a8',
  navy: '#16257a',
  paper: '#f1eadb',
  paperBright: '#fbf7ee',
  ink: '#0c0f1a',
  yellow: '#ffc83d',
  plum: '#7b2d6e',
  white: '#ffffff',
} as const

export const activityColor: Record<Activity, string> = {
  idle: '#7d879c',
  queued: '#a9b3c7',
  running: '#38b6ff',
  waiting: '#ff9f1a',
  completed: '#2ed58a',
  failed: '#ff4b3e',
  recovering: '#b18cff',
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
