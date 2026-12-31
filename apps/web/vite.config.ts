import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { defineConfig } from 'vitest/config';

// `vite build` output is served by apps/gateway. In dev, everything that is not the UI goes to a running gateway.
const gateway = process.env.AF_GATEWAY_URL ?? 'http://127.0.0.1:4600';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': path.resolve(__dirname, '.') } },
  server: {
    proxy: Object.fromEntries(['/api', '/workspace', '/gw'].map((prefix) => [prefix, { target: gateway, changeOrigin: true }])),
  },
  test: {
    environment: 'jsdom',
    globals: true,
    env: { VITE_TRANSPORT: 'mock' },
    setupFiles: ['./src/test/setup.ts'],
    exclude: ['e2e/**', 'node_modules/**', 'dist/**'],
  },
});
