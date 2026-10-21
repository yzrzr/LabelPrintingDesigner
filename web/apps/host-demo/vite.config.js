import vue from '@vitejs/plugin-vue';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { defineConfig } from 'vite';

const REPO = resolve(import.meta.dirname, '../../..');

export default defineConfig({
  plugins: [
    vue(),
    {
      name: 'repo-fonts',
      configureServer(server) {
        server.middlewares.use('/fonts', (req, res, next) => {
          const name = decodeURIComponent((req.url ?? '/').split('?')[0]).replace(/^\/+/, '');
          const file = join(REPO, 'fonts', name);
          if (!name || name.includes('..') || !existsSync(file) || !statSync(file).isFile()) return next();
          res.setHeader('Content-Type', name.endsWith('.json') ? 'application/json' : 'font/otf');
          createReadStream(file).pipe(res);
        });
      },
    },
  ],
  define: { 'process.env.NODE_ENV': JSON.stringify('development') },
  server: {
    host: '127.0.0.1',
    port: 5174,
    strictPort: true,
    fs: { allow: [REPO] },
    // examples/host-backend (go run .)
    proxy: { '/api': process.env.HOST_BACKEND ?? 'http://127.0.0.1:8090' },
  },
});
