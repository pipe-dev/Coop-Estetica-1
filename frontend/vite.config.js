import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// S.H.I.E.L.D. Pillar 11: Chunking & Asset Compression (API IA servida exclusivamente desde el backend NestJS)
export default defineConfig({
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
