import process from 'node:process';
import { URL } from 'node:url';
import { expect } from '@playwright/test';
import { test } from './fixtures.mjs';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { examples } from '../scripts/illustration-examples.mjs';

async function agent(page, name, args) {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [
      'scripts/workbench-mcp.mjs',
      ...(args ? ['--call', name, JSON.stringify(args)] : ['--example', name]),
    ],
    { env: { ...process.env, WORKBENCH_PORT: new URL(page.url()).port } },
  );
  return JSON.parse(stdout);
}

test('首页直接出现可拖动的图解，更新或撤下不清空草稿', async ({
  page,
  connectEnglish,
}, info) => {
  await connectEnglish();
  const draft = page.getByLabel('添加今日待办');
  await draft.fill('记录导数的两种含义');
  const { revision } = await agent(page, 'tangent');
  const diagram = page.locator('.mw-figure');
  const slider = diagram.getByRole('slider', { name: '横坐标增量 h' });
  await expect(slider).toBeVisible();
  await expect(draft).toBeFocused();
  await expect(diagram.getByText('k = 1.20')).toBeVisible();
  await slider.fill('16');
  await expect(diagram.getByText(/斜率公式变成了/)).toBeVisible();
  await slider.press('ArrowRight');
  await expect(diagram.getByText('k = 2.05')).toBeVisible();
  await diagram.getByRole('button', { name: '上一步' }).click();
  await expect(slider).toHaveValue('16');
  await slider.fill('28');
  await page.screenshot({ path: info.outputPath('tangent.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: info.outputPath('compact.png') });
  expect(await diagram.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
  const changed = await agent(page, 'set_illustration', {
    target: 'home',
    revision,
    diagram: {
      ...examples.process.diagram,
      title: '<img src=x onerror="alert(1)">',
    },
  });
  await expect(diagram.getByText(/<img src=x/)).toBeVisible();
  await expect(diagram.locator('img')).toHaveCount(0);
  await agent(page, 'set_illustration', {
    target: 'home',
    revision: changed.revision,
    diagram: null,
  });
  await expect(diagram).toHaveCount(0);
  await expect(draft).toHaveValue('记录导数的两种含义');
});

test('图解只随本题核对区出现，可以原地改动，切题后不泄露', async ({
  page,
  connectEnglish,
}, info) => {
  await connectEnglish();
  await page.getByTestId('home-start-practice').click();
  await page.getByRole('button', { name: '体验 6 题' }).click();
  const navigation = page.getByLabel('题目导航');
  await navigation.getByRole('button', { name: '5', exact: true }).click();
  await expect(page.getByText(/在单处理机多道批处理系统中/)).toBeVisible();
  const { revision } = await agent(page, 'process');
  const current = async () =>
    (
      await agent(page, 'list_questions', {
        source: 'mock',
        scope: 'reviewing',
      })
    ).items.map((q) => q.id);
  const diagram = page.locator('.mw-figure');
  await expect(diagram).toHaveCount(0);
  expect(await current()).toEqual([]);
  await page.getByRole('button', { name: /阻塞态 → 运行态/ }).click();
  await expect(diagram.getByText(/进程 P 请求读盘/)).toBeVisible();
  await expect.poll(current).toEqual([examples.process.target.questionId]);
  await diagram.getByRole('button', { name: '读盘完成' }).click();
  await expect(diagram.getByText(/P 进入就绪队列/)).toBeVisible();
  await diagram.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('process.png') });
  await diagram.getByRole('button', { name: '切换进程' }).press('Enter');
  await expect(diagram.getByText(/P 才占用 CPU/)).toBeVisible();
  await agent(page, 'set_illustration', {
    ...examples.process,
    revision,
    diagram: { ...examples.process.diagram, title: '一次调度的过程' },
  });
  await expect(diagram.getByText('一次调度的过程')).toBeVisible();
  await navigation.getByRole('button', { name: '2', exact: true }).click();
  await expect(diagram).toHaveCount(0);
  await expect.poll(current).toEqual([]);
});
