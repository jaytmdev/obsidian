import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  main: {},
  // A sandboxed preload must be CommonJS.
  preload: {
    build: {
      rollupOptions: { input: { index: 'src/preload/index.ts', overlay: 'src/preload/overlay.ts' }, output: { format: 'cjs', entryFileNames: '[name].cjs' } }
    }
  },
  renderer: {
    // The overlay over a game is a small page of its own.
    build: { rollupOptions: { input: { index: 'src/renderer/index.html', overlay: 'src/renderer/overlay.html' } } },
    plugins: [
      react(),
      {
        // Only live reload needs inline scripts and its own connection.
        name: 'strict-csp',
        apply: 'build',
        transformIndexHtml: (html) => html
            .replace("script-src 'self' 'unsafe-inline'", "script-src 'self'")
            .replace("connect-src 'self' ws://localhost:*", "connect-src 'self'")
      }
    ]
  }
})
