import { expect } from '@playwright/test';
import { env, platform } from 'node:process';
import { test } from './fixtures.mjs';

test('从首页保存连接后显示真实任务，刷新后仍能打开已核对的英语项目', async ({
  page,
  connectEnglish,
}) => {
  await connectEnglish();
  await expect(
    page.getByRole('progressbar', { name: '今日计划完成度' }),
  ).toHaveAttribute('value', '3');
  await page.reload();
  await page.getByRole('button', { name: '继续今日练习' }).click();
  await expect(
    page.frameLocator('iframe').getByRole('heading', { name: '今日练习' }),
  ).toBeVisible();
});

test('英语计划完成后刷新显示满进度，仍能查看今日成果', async ({
  page,
  connectEnglish,
}) => {
  const english = await connectEnglish();
  english.finishPlan();
  await page.getByRole('button', { name: '刷新项目状态' }).click();
  await expect(
    page.getByRole('progressbar', { name: '今日计划完成度' }),
  ).toHaveAttribute('value', '10');
  await expect(page.getByText('0 项待练', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '查看今日成果' }).click();
  await expect(
    page.frameLocator('iframe').getByRole('heading', { name: '今日练习' }),
  ).toBeVisible();
});

test('数学检查无响应时，英语进度仍可见，超时后能手动重试', async ({
  page,
  connectEnglish,
}) => {
  await page.clock.install();
  await connectEnglish();
  const refresh = page.getByRole('button', { name: '刷新项目状态' });
  await expect(refresh).toBeEnabled();

  // Only the next math response is held. All retries reach the real server.
  await page.route('**/api/projects/math', () => {}, { times: 1 });
  const finished = (id) =>
    page.waitForEvent('requestfinished', (req) =>
      req.url().endsWith('/api/projects/' + id),
    );
  await Promise.all([
    page.waitForRequest('**/api/projects/math'),
    finished('english'),
    finished('computer'),
    refresh.click(),
  ]);
  await expect(refresh).toBeDisabled();
  await page.clock.fastForward(23000);
  await expect(page.getByRole('alert')).toHaveText(/^数学项目检查失败/);
  await expect(page.getByText('7 项待练', { exact: true })).toBeVisible();
  await expect(refresh).toBeEnabled();
  await refresh.click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(refresh).toBeEnabled();
});

test('取消后重新打开设置，迟到的旧响应不能覆盖本次编辑', async ({
  page,
  connectEnglish,
}) => {
  await connectEnglish();
  const open = page.getByRole('button', { name: '连接设置' });
  const dialog = page.getByRole('dialog', { name: '连接设置' });
  const math = dialog.getByLabel('数学网址');
  const first = Promise.withResolvers();
  await page.route('**/api/config', (route) => first.resolve(route), {
    times: 1,
  });

  await open.click();
  const pending = await first.promise;
  await dialog.getByRole('button', { name: '取消' }).click();
  await expect(open).toBeEnabled();
  await open.click();
  const draft = (await dialog.getByLabel('英语网址').inputValue()) + 'math/';
  await math.fill(draft);

  // Deliver the first read only after the second dialog already has new input.
  const finished = page.waitForEvent(
    'requestfinished',
    (req) => req.url() === pending.request().url(),
  );
  await pending.fulfill({ response: await pending.fetch() });
  await finished;
  await dialog.getByRole('button', { name: '保存并检查' }).click();
  await open.click();
  await expect(math).toHaveValue(draft, { timeout: 2000 });
});

for (const [label, width] of [
  ['desktop', 1280],
  ['compact', 390],
]) {
  test(`首页布局 ${label} @visual`, async ({ page, connectEnglish }) => {
    await page.setViewportSize({ width, height: 850 });
    await connectEnglish();
    await expect(
      page.getByRole('button', { name: '刷新项目状态' }),
    ).toBeEnabled();
    await page.mouse.move(0, 0);
    await page.evaluate(() => globalThis.document.fonts.ready);
    for (const [id, name] of [
      ['projects', '学习项目'],
      ['english', '英语单词待刷'],
    ]) {
      const region = page.getByRole('region', { name });
      await expect(region).toBeVisible();
      const overflow = await region.evaluate((element) => {
        const { left, right } = element.getBoundingClientRect();
        return Math.max(
          -left,
          right - globalThis.innerWidth,
          element.scrollWidth - element.clientWidth,
        );
      });
      expect(overflow, name + '超出可用宽度').toBeLessThanOrEqual(1);
      if (platform === 'darwin') {
        const runner = env.GITHUB_ACTIONS && id === 'projects' ? '-github' : '';
        await expect(region).toHaveScreenshot(`${label}-${id}${runner}.png`, {
          animations: 'disabled',
          maxDiffPixelRatio: 0.005,
        });
      }
    }
  });
}

test('首页按需加载编辑器，打开笔记后才请求编辑器和公式渲染代码', async ({
  page,
  connectEnglish,
}) => {
  const scripts = [];
  page.on('request', (request) => {
    if (request.resourceType() === 'script') scripts.push(request.url());
  });
  await connectEnglish();
  expect(scripts.join('\n')).not.toMatch(
    /\/(NoteEditor|codemirror-core|markdownSyntax|FlashcardReviewView|InsightsView|module\.no-external)-/,
  );
  await page.getByTestId('open-md-editor-icon').click();
  await expect(
    page.getByTestId('note-drawer').locator('.cm-editor'),
  ).toBeVisible();
  expect(scripts).toContainEqual(expect.stringMatching(/\/NoteEditor-/));
  expect(scripts).toContainEqual(expect.stringMatching(/\/codemirror-core-/));
  expect(scripts).toContainEqual(expect.stringMatching(/\/markdownSyntax-/));
});

test('编辑器资源加载失败时仍可使用首页和源码编辑', async ({
  page,
  connectEnglish,
}) => {
  await connectEnglish();
  await page.route('**/assets/NoteEditor-*.js', (route) => route.abort());
  await page.getByTestId('open-md-editor-icon').click();
  const drawer = page.getByTestId('note-drawer');
  await expect(drawer.getByRole('alert')).toContainText('刷新页面重试');
  await expect(page.getByTestId('home-view')).toBeVisible();
  await drawer.getByRole('button', { name: '源码' }).click();
  await expect(drawer.getByTestId('source-editor')).toBeEditable();
});
