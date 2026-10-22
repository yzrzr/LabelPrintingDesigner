import vue from '@vitejs/plugin-vue';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';

// `vite build`                    → dist/label-designer.js (ESM, `vue` external, for Vue hosts)
// `vite build --mode standalone`  → dist/label-designer.standalone.js (everything bundled; any framework / plain JS)
export default defineConfig(({ mode }) => {
  const standalone = mode === 'standalone';
  return {
    plugins: [vue()],
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    build: {
      outDir: 'dist',
      emptyOutDir: !standalone,
      sourcemap: true,
      lib: {
        entry: standalone ? resolve(import.meta.dirname, 'src/standalone.ts') : resolve(import.meta.dirname, 'src/index.ts'),
        formats: ['es'],
        fileName: () => (standalone ? 'label-designer.standalone.js' : 'label-designer.js'),
      },
      rollupOptions: { external: standalone ? [] : ['vue'] },
    },
  };
});
