import { resolve } from 'node:path';
import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    // Bind dual-stack so localhost, 127.0.0.1, and LAN clients all connect.
    host: '::',
    port: 5173,
    strictPort: true,
    allowedHosts: ['.trycloudflare.com', '.ngrok-free.app', '.ngrok.app', '.loca.lt'],
    proxy: {
      '/signal': {
        target: 'ws://127.0.0.1:8787',
        ws: true,
        changeOrigin: true,
      },
    },
  },
  build: {
    target: 'es2022',
    sourcemap: true,
    rollupOptions: {
      input: {
        root: resolve(import.meta.dirname, 'index.html'),
        internet: resolve(import.meta.dirname, 'internet/index.html'),
        mmmm: resolve(import.meta.dirname, 'mmmm/index.html'),
      },
    },
  },
});
