import { expect } from '@playwright/test';
import { test } from './fixtures.mjs';

test('手动待办的完成和删除状态在刷新后保留', async ({
  page,
  connectEnglish,
}) => {
  await connectEnglish();
  const input = page.getByLabel('添加今日待办');
  await input.fill('复习词根');
  await input.press('Enter');
  const todo = page.getByRole('checkbox', { name: '切换待办「复习词根」状态' });
  await todo.click();
  await expect(todo).toBeChecked();
  await page.reload();
  await expect(todo).toBeChecked();
  await page.getByRole('button', { name: '删除待办「复习词根」' }).click();
  await expect(todo).toHaveCount(0);
  await page.reload();
  await expect(input).toBeVisible();
  await expect(todo).toHaveCount(0);
});

// Each Playwright context gets a fresh origin-private file system. Only the
// native picker is substituted. Chromium handles file IO, persistence and reload.
test('从目录打开笔记、保存并重读，在复习中翻面、评分和撤销', async ({
  page,
  connectEnglish,
}) => {
  await page.addInitScript(() => {
    globalThis.showDirectoryPicker = async () =>
      (await globalThis.navigator.storage.getDirectory()).getDirectoryHandle(
        'test-vault',
      );
  });
  await connectEnglish();
  await page.evaluate(async () => {
    const root = await globalThis.navigator.storage.getDirectory();
    const folder = await root.getDirectoryHandle('test-vault', {
      create: true,
    });
    const file = await folder.getFileHandle('words.md', { create: true });
    const writer = await file.createWritable();
    await writer.write('#flashcards/words\n\napple::苹果');
    await writer.close();
  });
  const open = async () => {
    await page.getByRole('button', { name: '打开笔记目录' }).click();
    await expect(
      page.getByRole('region', { name: '知识卡片待刷' }),
    ).toContainText('words');
  };
  await open();
  await page.getByTestId('open-md-editor-icon').click();
  const drawer = page.getByTestId('note-drawer');
  await drawer.getByRole('button', { name: '源码' }).click();
  const editor = drawer.getByRole('textbox');
  await expect(editor).toHaveValue('#flashcards/words\n\napple::苹果');
  const expected = '#flashcards/words\n\napple::苹果（名词）';
  await editor.fill(expected);
  const unsaved = drawer.getByLabel('未保存');
  await expect(unsaved).toBeVisible();
  await editor.press('ControlOrMeta+s');
  // Closing the writer replaces the file, invalidating snapshots taken mid-save.
  await expect(unsaved).toHaveCount(0);
  const saved = await page.evaluate(async () => {
    const dir = await globalThis.showDirectoryPicker();
    const file = await dir.getFileHandle('words.md');
    return (await file.getFile()).text();
  });
  expect(saved).toBe(expected);
  await page.reload();
  await open();
  await page.getByTestId('home-start-review').click();
  const front = page.getByTestId('review-card-front');
  await expect(front).toContainText('apple');
  await page.getByTestId('review-reveal-btn').click();
  await expect(page.getByTestId('review-card-back')).toContainText(
    '苹果（名词）',
  );
  await page.getByRole('button', { name: /^Good/ }).click();
  await expect(front).toHaveCount(0);
  await page.getByRole('button', { name: /撤销上一次评分/ }).click();
  await expect(front).toContainText('apple');
  await expect(page.getByTestId('review-card-back')).toHaveCount(0);
});
