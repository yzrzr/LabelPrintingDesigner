import vue from '@vitejs/plugin-vue';
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

const REPO = resolve(__dirname, '../../..');
const FONTS = join(REPO, 'fonts');

/** Serve and ship the repo-root fonts/ directory (same files and manifest the Go side uses). */
function repoFonts(): Plugin {
  return {
    name: 'repo-fonts',
    configureServer(server) {
      server.middlewares.use('/fonts', (req, res, next) => {
        const name = decodeURIComponent((req.url ?? '/').split('?')[0]).replace(/^\/+/, '');
        const file = join(FONTS, name);
        if (!name || name.includes('..') || !existsSync(file) || !statSync(file).isFile()) return next();
        res.setHeader('Content-Type', name.endsWith('.json') ? 'application/json' : 'font/otf');
        res.setHeader('Cache-Control', 'max-age=3600');
        createReadStream(file).pipe(res);
      });
    },
    generateBundle() {
      for (const f of readdirSync(FONTS)) this.emitFile({ type: 'asset', fileName: `fonts/${f}`, source: readFileSync(join(FONTS, f)) });
    },
  };
}

export default defineConfig({
  plugins: [vue(), repoFonts()],
  define: { 'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV ?? 'development') },
  server: { port: 5173, strictPort: true, fs: { allow: [REPO] } },
  preview: { port: 4173, strictPort: true },
  build: { chunkSizeWarningLimit: 2000 },
});
