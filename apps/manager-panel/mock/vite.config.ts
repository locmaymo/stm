import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'node:url';

/** The clickable mock-up: the panel's own React, kit and style sheet over made-up data. */
export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  publicDir: fileURLToPath(new URL('../public', import.meta.url)),
  base: './',
  define: { __STM_VERSION__: JSON.stringify('1.4.0') },
  plugins: [react()],
  server: { port: 7986, strictPort: true, host: '127.0.0.1', fs: { strict: false } },
  build: { outDir: 'dist', emptyOutDir: true, assetsInlineLimit: 0 },
});
