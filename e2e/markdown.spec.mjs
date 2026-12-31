import { readFile } from 'node:fs/promises';
import { URL } from 'node:url';
import { expect } from '@playwright/test';
import { test } from './fixtures.mjs';

test('快速切换笔记时高亮跟随方向键，取消后能接着输入', async ({
  page,
  connectEnglish,
}) => {
  await connectEnglish();
  const draft = page.getByLabel('添加今日待办');
  await draft.fill('整理');
  await draft.press('Control+p');
  const search = page.getByRole('combobox', { name: '搜索笔记' });
  await expect(search).toBeFocused();
  await search.press('Tab');
  await expect(search).toBeFocused();
  await page.setViewportSize({ width: 1100, height: 320 });
  const options = page
    .getByRole('listbox', { name: '笔记' })
    .getByRole('option');
  await expect(options.last()).toBeEnabled();
  await expect(options.last()).not.toBeInViewport();
  const count = await options.count();
  for (let i = 1; i < count; i++) await search.press('ArrowDown');
  await expect(options.last()).toHaveAttribute('aria-selected', 'true');
  await expect(options.last()).toBeInViewport({ ratio: 0.95 });
  await expect(search).toBeFocused();
  await search.press('Escape');
  await expect(draft).toBeFocused();
  await page.keyboard.insertText('笔记');
  await expect(draft).toHaveValue('整理笔记');

  await draft.press('Control+k');
  await search.fill('曲线积分草稿');
  await search.press('Enter');
  await expect(search).toBeHidden();
  await expect(
    page.getByTestId('note-drawer').locator('.mw-drawer-title'),
  ).toHaveText('曲线积分草稿');
});

test('独立 Markdown 默认实时预览，不显示模式切换、插入工作台、保存和另存为按钮', async ({
  page,
  connectEnglish,
}) => {
  await connectEnglish();
  const api = [];
  page.on('request', (req) => {
    if (req.url().includes('/api/')) api.push(req.url());
  });
  await page.goto(new URL('/editor.html', page.url()).href);
  await expect(page.locator('.cm-content')).toBeEditable();
  expect(api).toEqual([]);
  const editor = page.locator('.md-tool');
  for (const name of ['预览', '阅读', '源码', '插入工作台', '保存', '另存为']) {
    await expect(editor.getByRole('button', { name })).toHaveCount(0);
  }
  await expect(editor.getByRole('button', { name: '新建' })).toBeVisible();
  await expect(editor.getByRole('button', { name: '打开' })).toBeVisible();
  await page.locator('.cm-content').click();
  await page.keyboard.insertText('# 一篇笔记');
  await expect(editor.getByLabel('未保存')).toBeVisible();
});

test('工作台的未保存源码和选区可在两个窗口间往返', async ({
  page,
  connectEnglish,
}) => {
  await connectEnglish();
  await page.getByTestId('open-md-editor-icon').click();
  const drawer = page.getByTestId('note-drawer');
  await drawer.getByRole('button', { name: '源码' }).click();
  const source = drawer.getByTestId('source-editor');
  await source.fill('# 我的草稿');
  const popup = page.waitForEvent('popup');
  await drawer.getByRole('button', { name: '拔到独立窗口' }).click();
  const child = await popup;
  const moved = child.getByTestId('source-editor');
  await expect(moved).toHaveValue('# 我的草稿');
  await expect(drawer).toBeHidden();
  await moved.fill('# 我的草稿\n\n新的一行');
  await moved.press('Home');
  await moved.press('Shift+ArrowRight');
  const dock = child.getByRole('button', { name: '插回工作台' });
  await expect(dock).toBeEnabled();
  // The click closes its own target. Chromium can report the close before
  // the protocol acknowledges the click. Always verify the receiving page.
  const closed = child.waitForEvent('close');
  try {
    await dock.click({ noWaitAfter: true });
  } catch (error) {
    if (!child.isClosed() || !error.message.includes('has been closed'))
      throw error;
  }
  await closed;
  await expect(source).toHaveValue('# 我的草稿\n\n新的一行');
  expect(
    await source.evaluate((el) => [el.selectionStart, el.selectionEnd]),
  ).toEqual([8, 9]);
});

test('关闭来源工作台后，独立窗口还能继续编辑并另存', async ({
  page,
  connectEnglish,
}) => {
  await connectEnglish();
  await page.getByTestId('open-md-editor-icon').click();
  const drawer = page.getByTestId('note-drawer');
  await drawer.getByRole('button', { name: '源码' }).click();
  await drawer.getByTestId('source-editor').fill('原稿');
  const popup = page.waitForEvent('popup');
  await drawer.getByRole('button', { name: '拔到独立窗口' }).click();
  const child = await popup;
  const moved = child.getByTestId('source-editor');
  await expect(moved).toHaveValue('原稿');
  await page.close();
  await expect(child.getByRole('button', { name: '另存为' })).toBeVisible();
  await moved.fill('继续写的草稿');
  await child.evaluate(() => {
    globalThis.showSaveFilePicker = undefined;
  });
  const download = child.waitForEvent('download');
  await child.getByRole('button', { name: '另存为' }).click();
  const file = await download;
  expect(await readFile(await file.path(), 'utf8')).toBe('继续写的草稿');
  await child.close();
});

test('实时预览在工作台弹窗保存后关闭，原处保留新内容', async ({
  page,
  connectEnglish,
}) => {
  await connectEnglish();
  await page.getByTestId('open-md-editor-icon').click();
  const drawer = page.getByTestId('note-drawer');
  await expect(drawer.locator('.cm-content')).toBeEditable();
  const popup = page.waitForEvent('popup');
  await drawer.getByRole('button', { name: '拔到独立窗口' }).click();
  const child = await popup;
  await expect(child.locator('.cm-content')).toBeEditable();
  await child.locator('.cm-content').click();
  await child.keyboard.insertText('一段新增文字');
  await expect(child.getByLabel('未保存')).toBeVisible();
  await child.getByRole('button', { name: '保存' }).click();
  await expect(child.getByLabel('未保存')).toHaveCount(0);
  await child.close();
  await expect(drawer.locator('.cm-content')).toContainText('一段新增文字');
  await expect(drawer.getByLabel('未保存')).toHaveCount(0);
});

test('独立编辑器可查找、替换、撤销和勾选任务，窄屏可跳到筛选出的章节', async ({
  page,
  connectEnglish,
}) => {
  await connectEnglish();
  await page.goto(new URL('/editor.html', page.url()).href);
  const body = page.locator('.cm-content');
  await expect(body).toBeEditable();
  await expect(page.getByTestId('article-rail')).toBeHidden();
  await body.click();
  await page.keyboard.insertText('# 开始\n- [ ] 整理草稿\n\n草稿');
  await body.press('Control+f');
  const input = page.getByLabel('查找内容');
  await expect(input).toBeFocused();
  await input.fill('草稿');
  await expect(page.getByText('1 / 2')).toBeVisible();
  await input.press('Enter');
  await expect(page.getByText('2 / 2')).toBeVisible();
  await page.getByRole('button', { name: '展开替换' }).click();
  await page.getByLabel('替换为').fill('笔记');
  await page.getByRole('button', { name: '全部替换' }).click();
  await expect(body).toContainText('整理笔记');
  await page.keyboard.press('Escape');
  await expect(body).toBeFocused();
  await body.press('ControlOrMeta+z');
  await expect(body).toContainText('整理草稿');
  await page.getByRole('checkbox', { name: '整理草稿' }).check();
  await expect(page.getByRole('checkbox', { name: '整理草稿' })).toBeChecked();
  await body.press('ControlOrMeta+a');
  await page.keyboard.insertText(
    Array.from({ length: 10 }, (_, i) => `## 章节 ${i}\n\n正文\n\n`).join(''),
  );
  await page.setViewportSize({ width: 390, height: 620 });
  await page.getByRole('button', { name: '目录和属性' }).click();
  const filter = page.getByLabel('筛选标题');
  await filter.fill('章节 3');
  await filter.press('Enter');
  await expect(body).toBeFocused();
  await expect(page.getByTestId('article-rail')).toBeHidden();
  await page.keyboard.insertText('前缀');
  await expect(body).toContainText('前缀## 章节 3');
  await page.getByRole('button', { name: '格式与插入' }).click();
  await page.getByRole('button', { name: '表格', exact: true }).click();
  await expect(body).toContainText('列一');
  expect(
    await page.locator('html').evaluate((el) => el.scrollWidth),
  ).toBeLessThanOrEqual(390);
});

test('笔记抽屉关闭查找后保留选区，格式操作能在源码中看到', async ({
  page,
  connectEnglish,
}) => {
  await connectEnglish();
  await page.getByTestId('open-md-editor-icon').click();
  const drawer = page.getByTestId('note-drawer');
  const body = drawer.locator('.cm-content');
  await body.click();
  await page.keyboard.insertText('独特的词');
  await body.press('Control+f');
  const input = drawer.getByLabel('查找内容');
  await input.fill('独特的词');
  await input.press('Escape');
  await expect(body).toBeFocused();
  await body.press('ControlOrMeta+b');
  await drawer.getByRole('button', { name: '源码' }).click();
  await expect(drawer.getByTestId('source-editor')).toHaveValue(
    /\*\*独特的词\*\*/,
  );
});
