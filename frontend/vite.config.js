import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// In dev, the frontend runs on 5173 and the API on 4000. Vite proxies
// /api and cookies through so the browser sees a single origin — no
// CORS setup needed. In prod, nginx serves the built SPA and reverse-
// proxies /api to the Node API on the same origin.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:4000',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
});
