import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

// The task page reads the Crew API under /api. In development and preview it goes to the owner listener of a local Crew server.
// CREW_API_URL points it elsewhere, for example at a test server on a free port.
const api = {
  '/api': {
    target: process.env.CREW_API_URL ?? 'http://127.0.0.1:4400',
    changeOrigin: true,
    rewrite: (path: string) => path.replace(/^\/api/, ''),
  },
}

export default defineConfig({
  // Relative asset paths, so the build can be served from any sub-path.
  base: './',
  plugins: [react()],
  server: { proxy: api },
  preview: { proxy: api },
  // three.js with post-processing is one large vendor chunk, and it is what the page is.
  build: { chunkSizeWarningLimit: 1800 },
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
})
