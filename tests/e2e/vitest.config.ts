import { defineConfig } from 'vitest/config'

// The Phase 1 end-to-end test: each file starts its own Crew server with Docker, so files run one at a time.
export default defineConfig({
  test: {
    include: ['src/**/*.e2e.test.ts'],
    fileParallelism: false,
    testTimeout: 600_000,
    hookTimeout: 1_800_000,
  },
})
