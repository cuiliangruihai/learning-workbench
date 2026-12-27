import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import path from "node:path";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
    },
  },
  test: {
    environment: "jsdom",
    globals: true,
    // Avoid CPU contention with the parallel CI lint, type and coverage checks.
    fileParallelism: !process.env.CI,
    coverage: {
      provider: "v8",
      thresholds: { lines: 80, branches: 75, functions: 65 },
      include: ["src/**/*.{ts,tsx}"],
      exclude: ["**/*.d.ts", "**/*.test.{ts,tsx}", "**/__tests__/**"],
      reportsDirectory: "../work/coverage/web",
      reporter: ["text-summary", "lcov", "json-summary"],
    },
    unstubGlobals: true,
    restoreMocks: true,
    allowOnly: !process.env.CI,
    setupFiles: ["./tests/setup.ts"],
    include: ["src/**/*.test.{ts,tsx}", "tests/**/*.test.{ts,tsx}"],
  },
});
