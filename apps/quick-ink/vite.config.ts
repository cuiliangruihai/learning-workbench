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
        __dirname,
        path.resolve(__dirname, '../../node_modules'),
        path.resolve(__dirname, '../../packages'),
      ],
    },
  },
  build: {
    outDir: path.resolve(__dirname, '../../work/quick-ink/web'),
    emptyOutDir: true,
    target: ['safari17', 'es2022'],
    sourcemap: false,
    cssCodeSplit: false,
  },
});
