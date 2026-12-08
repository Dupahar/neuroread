import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The backend (FastAPI) serves the built app from frontend/dist with SPA fallback.
// In development, Vite proxies /api to the local backend so cookies stay same-origin.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': { target: 'http://127.0.0.1:8000', changeOrigin: false },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2020',
  },
});
