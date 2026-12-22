import { readFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const __dirname = dirname(fileURLToPath(import.meta.url))
const pkg = JSON.parse(readFileSync(resolve(__dirname, 'package.json'), 'utf-8'))

// Versión publicada de la página: Vercel pone el commit que está construyendo en VERCEL_GIT_COMMIT_SHA.
// Fuera de Vercel (o si esa opción está apagada) se toma de git; sin git queda "desconocida".
function pageCommit() {
  const fromVercel = (process.env.VERCEL_GIT_COMMIT_SHA || '').slice(0, 7)
  if (fromVercel) return fromVercel
  try {
    return execSync('git rev-parse --short=7 HEAD', { cwd: __dirname, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() || 'desconocida'
  } catch {
    return 'desconocida'
  }
}

// S.H.I.E.L.D. Pillar 11: Chunking & Asset Compression (API IA servida exclusivamente desde el backend NestJS)
export default defineConfig({
  define: {
    'import.meta.env.VITE_APP_VERSION': JSON.stringify(pkg.version || '1.0.0'),
    'import.meta.env.VITE_APP_COMMIT': JSON.stringify(pageCommit())
  },
  plugins: [react()],
  server: {
    host: true,
    proxy: {
      '/api/admin': 'http://localhost:4000',
      '/api/auth': 'http://localhost:4000',
      '/api/appointments': 'http://localhost:4000',
      '/api/services': 'http://localhost:4000',
      '/api/products': 'http://localhost:4000',
      '/api/categories': 'http://localhost:4000',
      '/api/cash': 'http://localhost:4000',
      '/api/team': 'http://localhost:4000',
      '/api/clients': 'http://localhost:4000',
      '/api/config': 'http://localhost:4000',
      '/api/memberships': 'http://localhost:4000',
      '/api/closed-dates': 'http://localhost:4000',
      '/api/ai': 'http://localhost:4000'
    }
  },
  build: {
    chunkSizeWarningLimit: 1000,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) {
            if (id.includes('react') || id.includes('react-dom') || id.includes('react-router-dom')) {
              return 'vendor'
            }
            if (id.includes('framer-motion')) {
              return 'motion'
            }
            if (id.includes('lucide-react')) {
              return 'icons'
            }
          }
        },
      },
    },
  },
})
