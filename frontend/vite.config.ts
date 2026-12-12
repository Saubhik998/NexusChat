import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const target = process.env.NEXUS_API_TARGET ?? 'http://127.0.0.1:5000';
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { host: 'localhost', port: 5173, strictPort: true, hmr: process.env.NEXUS_E2E_DB ? false : undefined, proxy: {
    '/api': target, '/health': target, '/socket.io': { target, ws: true },
  } },
  test: { environment: 'jsdom', include: ['test/**/*.test.{ts,tsx}'] },
});
