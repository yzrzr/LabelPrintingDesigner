import vue from '@vitejs/plugin-vue';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';

const REPO = resolve(import.meta.dirname, '../../..');

export default defineConfig({
  plugins: [vue()],
  define: { 'process.env.NODE_ENV': JSON.stringify('development') },
  server: {
    host: '127.0.0.1',
    port: 5174,
    strictPort: true,
    fs: { allow: [REPO] },
    // examples/host-backend (go run .): templates, shared catalog, registered fonts, printing.
    proxy: { '/api': { target: process.env.HOST_BACKEND ?? 'http://127.0.0.1:8090', changeOrigin: true } },
  },
});
