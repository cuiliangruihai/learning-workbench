import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

export default defineConfig({
  base: './',
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5192,
    strictPort: true,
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
