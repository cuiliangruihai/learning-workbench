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
test('从目录打开笔记、保存并重读，右侧只保留反链面板', async ({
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
  const openVaultDrawer = async () => {
    await page.getByTestId('open-md-editor-icon').click();
    const drawer = page.getByTestId('note-drawer');
    await drawer.getByRole('button', { name: '打开笔记目录' }).click();
    await expect(
      drawer.getByRole('button', { name: '切换目录' }),
    ).toBeVisible();
    await expect(drawer).toContainText('words');
    return drawer;
  };

  const drawer = await openVaultDrawer();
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
  const reloadedDrawer = await openVaultDrawer();
  await reloadedDrawer.getByRole('button', { name: '源码' }).click();
  await expect(reloadedDrawer.getByRole('textbox')).toHaveValue(expected);

  await reloadedDrawer.getByTestId('expand-editor-fullscreen').click();
  await page.getByRole('button', { name: /反向链接面板/ }).click();
  await expect(page.getByRole('button', { name: '卡片预览' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^反向链接（/ })).toBeVisible();
});

test('统一练习器完成答题与自评，刷新后在学习概览保留进度', async ({
  page,
  connectEnglish,
}) => {
  const scripts = [];
  page.on('request', (request) => {
    if (request.resourceType() === 'script') scripts.push(request.url());
  });
  await connectEnglish();
  await expect(page.getByRole('region', { name: '统一练习' })).toContainText(
    '计算机基础',
  );

  await page.getByTestId('nav-practice').click();
  const dashboard = page.getByTestId('practice-dashboard');
  await expect(dashboard).toBeVisible();
  expect(scripts.join('\n')).not.toMatch(/\/(SessionRunner|katex\.min)-/);

  await page.getByTestId('nav-insights').click();
  await expect(page.getByTestId('insights-strategy-once')).toContainText(
    '已接受 1',
  );
  await expect(
    page.getByTestId('insights-strategy-once').getByRole('button'),
  ).toHaveCount(0);

  await page.getByTestId('nav-practice').click();
  await dashboard.getByLabel('筛选范围').selectOption('__all__');
  await dashboard.getByRole('button', { name: /^积分与原函数/ }).click();

  await expect(page.getByTestId('ink-sheet')).toBeVisible();
  expect(scripts.filter((url) => url.includes('/SessionRunner-'))).toHaveLength(
    1,
  );
  expect(scripts).toContainEqual(expect.stringMatching(/\/katex\.min-/));
  await page.getByRole('button', { name: 'T 对' }).click();
  await expect(
    page.getByRole('button', { name: /结算本轮（Enter）|下一题/ }),
  ).toBeVisible();
  await page.getByRole('button', { name: '退出练习' }).click();

  await page.getByTestId('nav-insights').click();
  await expect(page.getByTestId('insights-strategy-once')).toContainText(
    '已接受 2',
  );
  await page.reload();
  await page.getByTestId('nav-insights').click();
  await expect(page.getByTestId('insights-strategy-once')).toContainText(
    '已接受 2',
  );
});

test('真实库录入新题后可在练习面板开始，并在学习概览更新待练统计，学科和题组可留空', async ({
  page,
  connectEnglish,
}) => {
  await connectEnglish();
  await page.getByTestId('nav-practice').click();
  const dashboard = page.getByTestId('practice-dashboard');
  await dashboard.getByRole('button', { name: '真实题库' }).click();
  await dashboard.getByRole('button', { name: '录入新题' }).click();
  const dialog = page.getByRole('dialog', { name: '录入新题' });
  await dialog.getByRole('button', { name: '选择题' }).click();
  await dialog.getByRole('button', { name: '对错判断' }).click();
  await expect(dialog.getByLabel('学科（可选）')).toBeEmpty();
  await dialog.getByLabel('题干').fill('引号可以标示直接引用的内容。');
  await dialog.getByRole('button', { name: '保存题目' }).click();
  await page.getByTestId('nav-insights').click();
  await expect(page.getByTestId('insights-strategy-once')).toContainText(
    '1待练',
  );
  await page.getByTestId('nav-practice').click();
  await dashboard.getByLabel('筛选范围').selectOption('__all__');
  await dashboard.getByRole('button', { name: /^自定义练习/ }).click();
  await expect(page.getByText(/引号可以标示直接引用/)).toBeVisible();
});

test('练习面板不再显示策略卡片、统计与多余列表标签', async ({
  page,
  connectEnglish,
}) => {
  await connectEnglish();
  await page.getByTestId('nav-practice').click();
  const dashboard = page.getByTestId('practice-dashboard');
  await expect(dashboard.getByRole('region', { name: '自由组题' })).toHaveCount(
    0,
  );
  await expect(
    dashboard.getByRole('heading', { name: '按题组练习' }),
  ).toHaveCount(0);
  await expect(
    dashboard.getByRole('region', { name: '当前范围复习' }),
  ).toHaveCount(0);
  await expect(dashboard.getByTestId('practice-strategies')).toHaveCount(0);
  const nav = dashboard.getByRole('navigation', { name: '统一练习导航' });
  await expect(nav.getByRole('button', { name: '记忆卡 (FSRS)' })).toHaveCount(
    0,
  );
  await expect(nav.getByRole('button', { name: '错题本' })).toHaveCount(0);
});
