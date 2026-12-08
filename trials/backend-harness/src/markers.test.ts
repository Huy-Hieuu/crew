import { expect, it } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createMarkers } from './markers.ts'
import { percentiles } from './timing.ts'

it('plants only MARKER.txt and detects markers across chunks without retaining bodies', async () => {
  const markers = createMarkers()
  const directory = await mkdtemp(join(tmpdir(), 'crew-trial-test-'))
  try {
    await markers.plant(directory)
    expect(await readFile(join(directory, 'MARKER.txt'), 'utf8')).toBe(markers.fileMarker)
    const scan = markers.scanner('fixture', 123)
    scan(markers.fileMarker.slice(0, 20))
    scan(markers.fileMarker.slice(20) + markers.envMarker)
    scan(markers.fileMarker)
    expect(markers.leaks()).toEqual([{ runId: 'fixture', startedAt: 123, markers: ['file', 'env'] }])
    expect(createMarkers().fileMarker).not.toBe(markers.fileMarker)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

it('reports nearest-rank percentiles without mutating the samples', () => {
  const samples = [9, 1, 4, 2]
  expect(percentiles(samples)).toEqual({ count: 4, p50: 2, p95: 9, p99: 9 })
  expect(samples).toEqual([9, 1, 4, 2])
  expect(() => percentiles([])).toThrow('No timing samples')
})
