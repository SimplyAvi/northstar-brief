import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import type { Plugin } from 'vite'
import { createRssBridgeMiddleware } from './server/rss-bridge.ts'

function localRssBridge(): Plugin {
  return {
    name: 'northstar-local-rss-bridge',
    configureServer(server) {
      server.middlewares.use(createRssBridgeMiddleware())
    },
    configurePreviewServer(server) {
      server.middlewares.use(createRssBridgeMiddleware())
    },
  }
}

export default defineConfig({
  plugins: [localRssBridge(), react()],
  server: { proxy: { '/api/desk': 'http://127.0.0.1:4177' } },
  test: {
    environment: 'node',
  },
})
