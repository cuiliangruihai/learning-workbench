import { expect, test as base } from '@playwright/test';
import { listen } from '../server/testing/http.mjs';
import { createServer } from 'node:http';
import { writeFile } from 'node:fs/promises';
import { createWorkbench } from '../server/index.mjs';

function matchesError(patterns, text) {
  return patterns.some((pattern) =>
    pattern instanceof RegExp ? pattern.test(text) : text.includes(pattern),
  );
}

export const test = base.extend({
  tablet: null,
  browserErrors: [
    async ({ page }, use) => {
      const consoleErrors = [];
      const pageErrors = [];
      const allowedConsole = [];
      const allowedPage = [];
      let frozen = false;
      const onConsole = (msg) => {
        if (!frozen && msg.type() === 'error') consoleErrors.push(msg.text());
      };
      const onPageError = (error) => {
        if (!frozen)
          pageErrors.push(error.stack ?? error.message ?? String(error));
      };
      page.on('console', onConsole);
      page.on('pageerror', onPageError);
      await use({
        allowConsoleError(pattern) {
          allowedConsole.push(pattern);
        },
        allowPageError(pattern) {
          allowedPage.push(pattern);
        },
        // Stop recording right before fixture teardown shuts down test servers so
        // expected shutdown aborts (e.g. closing an active SSE stream) never flake.
        freeze() {
          frozen = true;
        },
      });
      page.off('console', onConsole);
      page.off('pageerror', onPageError);
      const unexpectedPage = pageErrors.filter(
        (text) => !matchesError(allowedPage, text),
      );
      const unexpectedConsole = consoleErrors.filter(
        (text) => !matchesError(allowedConsole, text),
      );
      expect(unexpectedPage, 'Unexpected pageerror').toEqual([]);
      expect(unexpectedConsole, 'Unexpected console.error').toEqual([]);
    },
    { auto: true },
  ],
  connectEnglish: async ({ page, tablet, browserErrors }, use, info) => {
    let completed = 3;
    const english = createServer((req, res) => {
      if (req.url === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end('<title>词汇内化</title><h1>今日练习</h1>');
      } else if (req.url === '/api/practice/today?include_tasks=false') {
        res.writeHead(200, {
          'content-type': 'Application/JSON; charset=utf-8',
        });
        res.end(
          JSON.stringify({
            review_count: 10 - completed,
            new_item_count: 2,
            review_item_count: 8,
            overdue_review_count: completed === 10 ? 0 : 1,
            plan_progress: { today_items: { completed, total: 10 } },
          }),
        );
      } else {
        res.writeHead(404).end();
      }
    });
    const configFile = info.outputPath('connections.json');
    let app;
    try {
      const englishURL = await listen(english);
      await use(async ({ viaUi = false, path = '/' } = {}) => {
        await writeFile(
          configFile,
          JSON.stringify({
            version: 1,
            projects: {
              english: viaUi
                ? { url: '', apiUrl: '' }
                : { url: englishURL, apiUrl: englishURL },
              math: { url: '' },
              computer: { url: '' },
            },
          }),
        );
        app = await createWorkbench({
          configFile,
          otd: tablet?.controller,
          assetDir: 'work/e2e-dist',
          vaultDir: info.outputPath('vault'),
          mockStatePath: info.outputPath('mock-state.json'),
          watchVault: false,
        });
        const baseURL = await listen(app);
        if (viaUi) {
          await connect(page, baseURL, englishURL);
        } else if (path === '/') {
          await page.goto(baseURL);
          await expect(
            page.getByText('7 项待练', { exact: true }),
          ).toBeVisible();
        } else {
          await page.goto(new globalThis.URL(path, baseURL).href);
        }
        return {
          baseURL,
          englishURL,
          finishPlan() {
            completed = 10;
          },
        };
      });
    } finally {
      // Freeze error capture before killing local servers while SSE/poll sockets are open.
      browserErrors.freeze();
      // Chromium can keep speculative sockets open after the last assertion.
      await Promise.all(
        [app, english].filter(Boolean).map((server) => {
          const closed = server[Symbol.asyncDispose]();
          server.closeAllConnections();
          return closed;
        }),
      );
    }
  },
});

async function connect(page, baseURL, englishURL) {
  await page.goto(baseURL);
  await page.getByRole('button', { name: '连接设置' }).click();
  const settings = page.getByRole('dialog', { name: '连接设置' });
  await settings.getByLabel('英语网址').fill(englishURL);
  await settings.getByLabel('英语 API 根地址').fill(englishURL);
  await settings.getByRole('button', { name: '保存并检查' }).click();
  await expect(page.getByText('7 项待练', { exact: true })).toBeVisible();
}
