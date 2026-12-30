import { expect } from '@playwright/test';
import { platform } from 'node:process';
import { test } from './fixtures.mjs';

function hasEnglishStyles(page) {
  return page.evaluate(() =>
    [...globalThis.document.styleSheets].some((sheet) =>
      [...sheet.cssRules].some((rule) => rule.selectorText === '.eng-shell'),
    ),
  );
}

test('从首页保存连接后显示真实任务，刷新后仍能打开已核对的英语项目', async ({
  page,
  connectEnglish,
}) => {
  await connectEnglish();
  await expect(
    page.getByRole('progressbar', { name: '今日计划完成度' }),
  ).toHaveAttribute('value', '3');
  await page.reload();
  expect(await hasEnglishStyles(page)).toBe(false);
  await page.getByRole('button', { name: '继续今日练习' }).click();
  await expect(
    page.getByRole('heading', { name: '按技能练一练' }),
  ).toBeVisible();
  expect(await hasEnglishStyles(page)).toBe(true);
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
    page.getByRole('heading', { name: '按技能练一练' }),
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
  await expect(math).toHaveValue(draft);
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
        await expect(region).toHaveScreenshot(`${label}-${id}.png`, {
          animations: 'disabled',
          maxDiffPixelRatio: 0.005,
        });
      }
    }
  });
}

test('首页用数字字体显示日期和时间轴，输入英文待办时再加载完整字体', async ({
  page,
  connectEnglish,
}) => {
  await page.clock.setFixedTime(new Date(2026, 0, 4, 12));
  await connectEnglish();
  const fonts = [];
  await page.route('**/*.woff2', (route) => {
    fonts.push(route.request().url());
    return route.continue();
  });
  await page.reload();
  await expect(page.getByText('1月4日 周日', { exact: true })).toBeVisible();
  await expect(page.getByText('7 项待练', { exact: true })).toBeVisible();
  const todo = page.getByLabel('添加今日待办');
  await todo.fill('复习第 2 章，整理笔记。');
  await page.evaluate(() => globalThis.document.fonts.ready);
  expect(fonts.sort()).toEqual([
    expect.stringMatching(/\/anthropic-mono-digits-/),
    expect.stringMatching(/\/anthropic-sans-digits-/),
  ]);

  await todo.fill('复习第 2 章，整理 Markdown 笔记。');
  await page.evaluate(() => globalThis.document.fonts.ready);
  expect(fonts).toContainEqual(
    expect.stringMatching(/\/anthropic-sans-300_800-normal-/),
  );
});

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
    /\/(NoteEditor|codemirror-core|markdownSyntax|katex\.min|EnglishWorkspaceView|PracticeView|InsightsView|module\.no-external)-/,
  );
  await page.getByTestId('open-md-editor-icon').click();
  await expect(
    page.getByTestId('note-drawer').locator('.cm-editor'),
  ).toBeVisible();
  expect(scripts).toContainEqual(expect.stringMatching(/\/NoteEditor-/));
  expect(scripts).toContainEqual(expect.stringMatching(/\/codemirror-core-/));
  expect(scripts).toContainEqual(expect.stringMatching(/\/katex\.min-/));
});

test('编辑器资源加载失败时仍可使用首页和源码编辑', async ({
  page,
  connectEnglish,
  browserErrors,
}) => {
  browserErrors.allowConsoleError(/ERR_FAILED|Failed to load resource/);
  await connectEnglish();
  await page.route('**/assets/NoteEditor-*.js', (route) => route.abort());
  await page.getByTestId('open-md-editor-icon').click();
  const drawer = page.getByTestId('note-drawer');
  await expect(drawer.getByRole('alert')).toContainText('刷新页面重试');
  await expect(page.getByTestId('home-view')).toBeVisible();
  await drawer.getByRole('button', { name: '源码' }).click();
  await expect(drawer.getByTestId('source-editor')).toBeEditable();
});

test('窄屏可读到学科名，并能进入对应学科题组与策略入口', async ({
  page,
  connectEnglish,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await connectEnglish();
  const practice = page.getByRole('region', { name: '统一练习' });
  const subject = practice.getByText('数学', { exact: true });
  await expect(subject).toBeInViewport();
  expect(await subject.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
  await subject.click();

  const dashboard = page.getByTestId('practice-dashboard');
  const nav = dashboard.getByRole('navigation', { name: '练习器导航' });
  await expect(nav).toBeVisible();
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    expect(
      await nav.evaluate((el) => {
        const buttons = [...el.querySelectorAll('button')];
        return buttons.every(
          (btn) =>
            btn.offsetTop === buttons[0].offsetTop &&
            btn.offsetHeight <
              2 * parseFloat(globalThis.getComputedStyle(btn).lineHeight),
        );
      }),
    ).toBe(true);
    expect(
      await dashboard.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    await expect(nav).toBeInViewport();
  }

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
});

test('可将待办拖入时间轴主轴并挂接支线，刷新后保留排程', async ({
  page,
  connectEnglish,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await connectEnglish();

  const input = page.getByLabel('添加今日待办');
  await input.fill('推导特征分解');
  await input.press('Enter');

  const viewport = page.getByTestId('timeline-viewport');
  await viewport.evaluate((el) => {
    el.scrollLeft = 0;
  });
  const worldBox = await page.locator('.mw-atlas-world').boundingBox();
  const dragTo = async (locator, worldX, worldY) => {
    const box = await locator.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(worldBox.x + worldX, worldBox.y + worldY, {
      steps: 10,
    });
    await page.mouse.up();
  };

  await dragTo(
    page.locator('.mw-todo-row', { hasText: '推导特征分解' }),
    320,
    92,
  );
  await expect(page.getByTestId('timeline-scheduled-count')).toHaveText('1');

  await dragTo(page.locator('.mw-todo-row', { hasText: '数学' }), 380, 198);
  await expect(page.getByTestId('timeline-scheduled-count')).toHaveText('2');
  await expect(page.getByTestId('timeline-node-subject:mock:数学')).toHaveClass(
    /is-branch/,
  );

  await page.reload();
  await expect(page.getByTestId('timeline-scheduled-count')).toHaveText('2');
  await expect(
    page.getByTestId('timeline-node-subject:mock:数学'),
  ).toBeVisible();
});
