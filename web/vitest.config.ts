import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { availableParallelism } from "node:os";
import path from "node:path";
import { stageWebCoverage } from "../scripts/web-coverage.mjs";

const reportsDirectory = "../work/coverage/web";

export default defineConfig({
  plugins: [
    react(),
    {
      name: "workbench-web-coverage",
      configureVitest({ vitest }) {
        const { coverage, watch, root } = vitest.config;
        if (!coverage.enabled || watch || coverage.reportsDirectory !== reportsDirectory) return;
        const reporters = coverage.reporter.map(([name]) => name);
        if (!reporters.includes("lcov") || !reporters.includes("json-summary")) return;
        const run = stageWebCoverage(path.resolve(root, reportsDirectory));
        coverage.reportsDirectory = run.directory;
        vitest.onClose(() => {
          try {
            run.finish();
          } catch (error) {
            process.exitCode = 1;
            throw error;
          }
        });
      },
    },
  ],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "src"),
    },
  },
  test: {
    environment: "jsdom",
    globals: true,
    pool: "vmThreads",
    isolate: true,
    // Leave room for the other checks running alongside Vitest.
    maxWorkers: Math.min(process.env.CI ? 4 : 6, Math.max(1, availableParallelism() - 1)),
    testTimeout: process.env.CI ? 15_000 : 10_000,
    expect: { requireAssertions: true },
    coverage: {
      provider: "v8",
      allowExternal: true,
      thresholds: { lines: 80, branches: 75, functions: 65 },
      include: ["**/web/src/**/*.{ts,tsx}", "**/packages/ink-kit/src/**/*.{ts,tsx}"],
      exclude: ["**/*.d.ts", "**/*.test.{ts,tsx}", "**/__tests__/**"],
      reportsDirectory,
      reporter: ["text-summary", "lcov", "json-summary"],
    },
    unstubGlobals: true,
    restoreMocks: true,
    allowOnly: !process.env.CI,
    setupFiles: ["./tests/setup.ts"],
    include: ["src/**/*.test.{ts,tsx}", "tests/**/*.test.{ts,tsx}"],
  },
});
