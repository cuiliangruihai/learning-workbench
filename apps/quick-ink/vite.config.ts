import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { lucideDirectImports } from '../../scripts/vite-lucide-direct.mjs';

export default defineConfig({
  base: './',
  plugins: [lucideDirectImports(), react()],
  optimizeDeps: {
    exclude: ['lucide-react'],
    entries: ['index.html'],
  },
  server: {
    host: '127.0.0.1',
    port: 5192,
    strictPort: true,
    warmup: {
      clientFiles: ['./src/main.tsx', './src/App.tsx'],
    },
    watch: {
      ignored: ['**/dist/**'],
    },
    fs: {
      allow: [
        import.meta.dirname,
        path.resolve(import.meta.dirname, '../../node_modules'),
        path.resolve(import.meta.dirname, '../../packages'),
      ],
    },
  },
  build: {
    outDir: path.resolve(import.meta.dirname, '../../work/quick-ink/web'),
    emptyOutDir: true,
    target: ['safari17', 'es2022'],
    sourcemap: false,
    cssCodeSplit: false,
  },
});
