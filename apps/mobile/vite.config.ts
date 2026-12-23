import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  // iOS 16.4 and Android WebView 111 or later.
  build: { target: ['safari16.4', 'chrome111'], sourcemap: false, assetsInlineLimit: 0 },
  server: {
    port: 5174,
    proxy: { '/api': 'http://localhost:8787', '/ws': { target: 'ws://localhost:8787', ws: true } },
  },
});
