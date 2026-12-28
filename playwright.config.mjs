import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  outputDir: './work/playwright',
  updateSnapshots: 'none',
  snapshotPathTemplate: process.env.GITHUB_ACTIONS
    ? '{testDir}/{testFilePath}-snapshots/{arg}-github-{platform}{ext}'
    : undefined,
  forbidOnly: !!process.env.CI,
  failOnFlakyTests: true,
  retries: process.env.CI ? 1 : 0,
  reporter: [
    ['list'],
    ['junit', { outputFile: 'work/reports/playwright.xml' }],
  ],
  use: {
    locale: 'zh-CN',
    colorScheme: 'light',
    browserName: 'chromium',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
});
