import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const server = process.env['LREMOTE_SERVER'] ?? 'http://localhost:8787';

export default defineConfig({
  plugins: [react()],
  build: { target: ['chrome120', 'firefox121', 'safari17'], sourcemap: true },
  // The proxy keeps Host unchanged, so the server sees matching Origin and Host when /ws opens.
  server: { port: 5173, proxy: { '/api': { target: server }, '/ws': { target: server, ws: true } } },
});
