import { configDefaults, defineConfig } from 'vitest/config'

// Tests that assert latency numbers. They run after every other test, one file at a time,
// so the measurement does not share the CPU with dozens of other test workers.
const timingTests = [
  'packages/durable-runner/src/latency.bench.test.ts',
  'packages/model-gateway/src/overhead.test.ts',
  'packages/tool-gateway/src/overhead.test.ts',
  'packages/supervisor/src/handoff.test.ts',
]

export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, 'tests/e2e/**', 'apps/console/**'],
    passWithNoTests: true,
    // Waits in the tests give up after 10 s; the default 5 s test timeout cut them short on a loaded machine.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          include: ['**/*.test.ts', '**/*.test.tsx'],
          exclude: [...configDefaults.exclude, 'tests/e2e/**', 'apps/console/**', ...timingTests],
        },
      },
      {
        extends: true,
        test: {
          name: 'timing',
          include: timingTests,
          fileParallelism: false,
          sequence: { groupOrder: 1 },
        },
      },
    ],
  },
})
