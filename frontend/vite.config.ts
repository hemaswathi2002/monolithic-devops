import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The browser always calls same-origin `/api/...`, and Vite proxies it to the backend.
// No CORS in dev, and the refresh-token cookie (Slice 2) stays first-party with SameSite=Lax.
const apiTarget = process.env.VITE_API_PROXY_TARGET ?? 'http://localhost:3000';
const usePolling = process.env.VITE_USE_POLLING === 'true';

export default defineConfig({
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    watch: usePolling ? { usePolling: true, interval: 300 } : {},
    proxy: {
      '/api': { target: apiTarget, changeOrigin: false },
      // Swagger UI, available at <frontend-origin>/docs whatever host port the backend uses.
      '/docs': { target: apiTarget, changeOrigin: false },
    },
  },
});
