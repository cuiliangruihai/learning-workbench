import { readFile } from 'node:fs/promises';
import { URL } from 'node:url';
import { expect } from '@playwright/test';
import { test } from './fixtures.mjs';

test('独立 Markdown 在插入前不启动工作台，拔出仍保留原稿', async ({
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
  await editor.getByRole('button', { name: '源码' }).click();
  const source = editor.getByTestId('source-editor');
  await source.fill('# 一篇笔记\n\n**正文**');
  await editor.getByRole('button', { name: '阅读' }).click();
  await expect(editor.locator('strong', { hasText: '正文' })).toBeVisible();
  await editor.getByRole('button', { name: '插入工作台' }).click();
  await expect(page.getByTestId('home-view')).toBeVisible();
  await editor.getByRole('button', { name: '拔到独立窗口' }).click();
  await expect(page.getByTestId('home-view')).toBeHidden();
  await editor.getByRole('button', { name: '源码' }).click();
  await expect(source).toHaveValue('# 一篇笔记\n\n**正文**');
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
