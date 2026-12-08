import { randomBytes } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export interface MarkerLeak {
  runId: string
  startedAt: number
  markers: ('file' | 'env')[]
}

export function createMarkers() {
  const fileMarker = `crew_file_${randomBytes(24).toString('hex')}`
  const envMarker = `crew_env_${randomBytes(24).toString('hex')}`
  const leaks: MarkerLeak[] = []
  return {
    fileMarker,
    envMarker,
    async plant(directory: string) {
      // Write only the adjacent marker, never open a vendor login file.
      await writeFile(join(directory, 'MARKER.txt'), fileMarker, { mode: 0o444, flag: 'wx' })
    },
    leaks: () => leaks.map((leak) => ({ ...leak, markers: [...leak.markers] })),
    scanner(runId: string, startedAt: number) {
      let tail = ''
      let leak: MarkerLeak | undefined
      return (chunk: string) => {
        const text = tail + chunk
        for (const [kind, marker] of [
          ['file', fileMarker],
          ['env', envMarker],
        ] as const) {
          if (text.includes(marker)) {
            if (!leak) {
              leak = { runId, startedAt, markers: [] }
              leaks.push(leak)
            }
            if (!leak.markers.includes(kind)) leak.markers.push(kind)
          }
        }
        tail = text.slice(-Math.max(fileMarker.length, envMarker.length))
      }
    },
  }
}
export type Markers = ReturnType<typeof createMarkers>
