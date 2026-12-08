import { performance } from 'node:perf_hooks'

export const timestamp = (): number => performance.timeOrigin + performance.now()

export function percentiles(samples: number[]) {
  if (samples.length === 0) throw new Error('No timing samples')
  const sorted = [...samples].sort((a, b) => a - b)
  const at = (percentile: number) => sorted[Math.ceil((sorted.length * percentile) / 100) - 1]!
  return { count: sorted.length, p50: at(50), p95: at(95), p99: at(99) }
}
