import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const server = process.env['NOIDESK_SERVER'] ?? 'http://localhost:8787';

export default defineConfig({
  plugins: [react()],
  build: { target: ['chrome120', 'firefox121', 'safari17'], sourcemap: true },
  // Proxy giữ nguyên Host, nên máy chủ thấy Origin và Host khớp nhau khi mở kênh /ws.
  server: { port: 5173, proxy: { '/api': { target: server }, '/ws': { target: server, ws: true } } },
});
