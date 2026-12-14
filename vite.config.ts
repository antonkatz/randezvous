import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

const { version } = JSON.parse(
  readFileSync(resolve(import.meta.dirname, 'package.json'), 'utf8'),
) as { version: string };
/**
 * One ID per build: the package version plus the build time, so a rebuild of
 * the same version still reaches open tabs. `src/update-check.ts` compares it
 * with `/version.json`.
 */
const BUILD_ID = `${version}+${Date.now().toString(36)}`;

function versionFile(): Plugin {
  return {
    name: 'rdz-version-file',
    apply: 'build',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: `${JSON.stringify({ version, build: BUILD_ID })}\n`,
      });
    },
  };
}

export default defineConfig({
  define: {
    __APP_BUILD__: JSON.stringify(BUILD_ID),
  },
  plugins: [versionFile()],
  server: {
    // Bind dual-stack so localhost, 127.0.0.1, and LAN clients all connect.
    host: '::',
    port: 5173,
    strictPort: true,
    allowedHosts: ['.trycloudflare.com', '.ngrok-free.app', '.ngrok.app', '.loca.lt'],
    proxy: {
      '/api': { target: 'http://127.0.0.1:8787', changeOrigin: true },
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
