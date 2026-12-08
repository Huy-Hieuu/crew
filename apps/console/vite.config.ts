import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  // Relative asset paths, so the build can be served from any sub-path.
  base: './',
  plugins: [react()],
  // three.js with post-processing is one large vendor chunk, and it is what the page is.
  build: { chunkSizeWarningLimit: 1800 },
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
})
