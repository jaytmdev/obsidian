import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  main: {},
  // A sandboxed preload must be CommonJS.
  preload: {
    build: { rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } } }
  },
  renderer: {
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
