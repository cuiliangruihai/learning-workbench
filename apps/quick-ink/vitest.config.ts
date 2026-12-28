import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    globals: true,
    pool: 'threads',
    expect: { requireAssertions: true },
    fileParallelism: !process.env.CI,
    unstubGlobals: true,
    restoreMocks: true,
    allowOnly: !process.env.CI,
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
