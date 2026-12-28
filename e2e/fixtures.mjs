import { expect, test as base } from '@playwright/test';
import { listen } from '../server/testing/http.mjs';
import { createServer } from 'node:http';
import { writeFile } from 'node:fs/promises';
import { createWorkbench } from '../server/index.mjs';

export const test = base.extend({
  tablet: null,
  connectEnglish: async ({ page, tablet }, use, info) => {
    const configFile = info.outputPath('connections.json');
    await writeFile(
      configFile,
      JSON.stringify({
        version: 1,
        projects: {
          english: { url: '', apiUrl: '' },
          math: { url: '' },
          computer: { url: '' },
        },
      }),
    );
    const app = await createWorkbench({
      configFile,
      otd: tablet?.controller,
      assetDir: 'work/e2e-dist',
      vaultDir: info.outputPath('vault'),
      mockStatePath: info.outputPath('mock-state.json'),
      watchVault: false,
    });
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
    try {
      const url = await listen(english);
      const baseURL = await listen(app);
      await use(async () => {
        await connect(page, baseURL, url);
        return {
          finishPlan() {
            completed = 10;
          },
        };
      });
    } finally {
      // Chromium can keep speculative sockets open after the last assertion.
      await Promise.all(
        [app, english].map((server) => {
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
