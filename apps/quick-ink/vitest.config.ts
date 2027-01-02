import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    globals: true,
    pool: 'vmThreads',
    isolate: true,
    testTimeout: process.env.CI ? 15_000 : 10_000,
    expect: { requireAssertions: true },
    fileParallelism: !process.env.CI,
    unstubGlobals: true,
    restoreMocks: true,
    allowOnly: !process.env.CI,
    setupFiles: ['./src/__tests__/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      exclude: [
        '**/*.d.ts',
        '**/*.test.{ts,tsx}',
        'src/__tests__/**',
        'src/main.tsx',
        'src/types.ts',
      ],
      thresholds: { lines: 70, branches: 60, functions: 60 },
      reporter: ['text-summary'],
    },
  },
});
