import { expect } from '@playwright/test';
import { test, drawPenStroke } from './tablet-fixture.mjs';

async function configurePaper(page, setting) {
  await page.getByTestId('ink-otd-toggle').click();
  const panel = page.getByTestId('ink-otd-popover');
  await panel.getByRole('button', { name: setting }).click();
  await panel.getByRole('button', { name: '关闭手绘板设置面板' }).click();
}

async function addPage(page) {
  const surface = page.getByTestId('ink-surface');
  const { x, y } = await surface.boundingBox();
  for (const type of ['pointerdown', 'pointerup']) {
    await surface.dispatchEvent(type, {
      pointerType: 'pen',
      pointerId: 47,
      clientX: x + 225,
      clientY: y + 260,
      button: 1,
      buttons: type === 'pointerdown' ? 4 : 0,
    });
  }
  await page.getByRole('menuitem', { name: '加页' }).click();
}

async function expectZeroButtonsOverlappingSheet(page) {
  const overlaps = await page.evaluate(() => {
    const sheet = globalThis.document.querySelector(
      '[data-testid="ink-sheet"]',
    );
    if (!sheet) return ['missing-ink-sheet'];
    const sr = sheet.getBoundingClientRect();
    const hits = [];
    const controls = globalThis.document.querySelectorAll(
      'button, [role="tab"], [role="button"], input, textarea, select, a',
    );
    for (const el of controls) {
      const style = globalThis.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      if (Number(style.opacity) === 0) continue;
      if (style.pointerEvents === 'none') continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      const ix = Math.min(sr.right, r.right) - Math.max(sr.left, r.left);
      const iy = Math.min(sr.bottom, r.bottom) - Math.max(sr.top, r.top);
      if (ix > 0.5 && iy > 0.5) {
        const left = Math.max(sr.left, r.left);
        const right = Math.min(sr.right, r.right);
        const top = Math.max(sr.top, r.top);
        const bottom = Math.min(sr.bottom, r.bottom);
        const points = [
          [(left + right) / 2, (top + bottom) / 2],
          [left + Math.min(2, ix / 4), top + Math.min(2, iy / 4)],
          [right - Math.min(2, ix / 4), top + Math.min(2, iy / 4)],
          [left + Math.min(2, ix / 4), bottom - Math.min(2, iy / 4)],
          [right - Math.min(2, ix / 4), bottom - Math.min(2, iy / 4)],
        ];
        const actuallyTouchable = points.some(([px, py]) => {
          const hit = globalThis.document.elementFromPoint(px, py);
          return hit && (hit === el || el.contains(hit));
        });
        if (actuallyTouchable) {
          hits.push(
            `${el.tagName}:${(el.textContent || '').trim().slice(0, 20)} (${Math.round(ix)}x${Math.round(iy)})`,
          );
        }
      }
    }
    return hits;
  });
  expect(overlaps).toEqual([]);
}

// Use the demo session with a stable three-question deck, including on reload.
// All progress, ink, status and driver writes go through the real local service.
async function openDeck(page, connectEnglish, deck = '多元微积分') {
  await page.route('**/api/practice/bootstrap?*', async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    if (json.source === 'mock' && json.questions)
      json.questions = json.questions.filter((q) => q.deck === deck);
    await route.fulfill({ response, json });
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await connectEnglish();
  await page
    .getByRole('region', { name: '统一练习' })
    .getByRole('button', { name: /数学/ })
    .click();
  await page.getByRole('button', { name: '体验 3 题' }).click();
}

test('数学刷题手绘板完整工作流：KaTeX分栏、Pen手写、快捷键、矢量快照、深浅主题与刷新留存', async ({
  page,
  connectEnglish,
}) => {
  const consoleErrors = [];
  const pageErrors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });
  page.on('pageerror', (err) => {
    pageErrors.push(String(err));
  });

  await openDeck(page, connectEnglish);

  // Question 1 (math fill): defaults to full-width landscape side-by-side on the right
  const sheet = page.getByTestId('ink-sheet');
  const stage = page.getByTestId('ink-canvas-stage');
  await expect(page.getByTestId('math-ink-board')).toBeVisible();
  await expect(stage.locator('canvas')).toHaveCount(4);
  await expect(page.locator('.pw-question-pane .katex')).toHaveCount(0);
  await expect(
    page.locator('.pw-question-pane .pw-fill-area.is-compact-pad'),
  ).toBeVisible();
  await expect(
    page.getByTestId('ink-sheet-question').locator('.katex').first(),
  ).toBeVisible();
  await expect(
    page.getByTestId('ink-sheet-question').locator('.pw-sheet-blank'),
  ).toHaveCount(2);
  await expect(page.locator('.pw-ink-sheet button')).toHaveCount(0);

  await expect(sheet).toHaveAttribute('data-sheet-mode', 'fit');
  await expect(sheet).toHaveAttribute('data-orientation', 'landscape');
  const fitBox = await sheet.boundingBox();
  const stemBox = await page.locator('.pw-question-pane').boundingBox();
  expect(fitBox.width).toBeGreaterThanOrEqual(700);
  expect(fitBox.height).toBeGreaterThanOrEqual(780);
  // Side-by-side: paper sits cleanly to the right of the question column
  expect(fitBox.x).toBeGreaterThanOrEqual(stemBox.x + stemBox.width - 2);
  await expectZeroButtonsOverlappingSheet(page);

  // Switch to 1:1 physical L310 sheet (landscape 160x100mm -> ~809x506px) and portrait (506x809px)
  await configurePaper(page, /1:1 实体尺寸/);
  await expect(sheet).toHaveAttribute('data-sheet-mode', 'physical');
  await expect(sheet).toHaveAttribute('data-physical-scale', '1');
  const landscapeBox = await sheet.boundingBox();
  expect(landscapeBox.width).toBeGreaterThanOrEqual(795);
  expect(landscapeBox.width).toBeLessThanOrEqual(820);
  expect(landscapeBox.height).toBeGreaterThanOrEqual(495);
  expect(landscapeBox.height).toBeLessThanOrEqual(515);
  await expectZeroButtonsOverlappingSheet(page);

  // Toggle landscape -> portrait (100x160mm -> ~506x809px)
  await configurePaper(page, /竖放·线朝上/);
  await expect(sheet).toHaveAttribute('data-orientation', 'portrait');
  const physicalBox = await sheet.boundingBox();
  expect(physicalBox.width).toBeGreaterThanOrEqual(495);
  expect(physicalBox.width).toBeLessThanOrEqual(515);
  expect(physicalBox.height).toBeGreaterThanOrEqual(795);
  expect(physicalBox.height).toBeLessThanOrEqual(820);
  expect(Math.abs(physicalBox.width / physicalBox.height - 0.625)).toBeLessThan(
    0.02,
  );
  await expectZeroButtonsOverlappingSheet(page);

  // Capture clean Portrait 1:1 side-by-side solving state
  await page.screenshot({
    path: test.info().outputPath('math-solving.png'),
  });

  // Switch back to full-bleed landscape paper
  await configurePaper(page, /正常横放/);
  await expect(sheet).toHaveAttribute('data-orientation', 'landscape');
  await configurePaper(page, /铺满书写区/);
  await expect(sheet).toHaveAttribute('data-sheet-mode', 'fit');
  await expectZeroButtonsOverlappingSheet(page);

  // Q collapses side column to maximize full-bleed paper, then restores it
  await page.keyboard.press('q');
  await expect(page.locator('.pw-question-pane')).toHaveCount(0);
  const collapsedBox = await sheet.boundingBox();
  expect(collapsedBox.width).toBeGreaterThanOrEqual(1380);
  expect(collapsedBox.height).toBeGreaterThanOrEqual(750);
  await expectZeroButtonsOverlappingSheet(page);
  await page.keyboard.press('q');
  await expect(page.locator('.pw-question-pane')).toBeVisible();

  // Toggle back to exact Portrait 1:1 physical size
  await configurePaper(page, /竖放·线朝上/);
  await configurePaper(page, /1:1 实体尺寸/);
  await expect(sheet).toHaveAttribute('data-sheet-mode', 'physical');
  await expect(sheet).toHaveAttribute('data-physical-scale', '1');
  const restoredPhysicalBox = await sheet.boundingBox();
  await expect(restoredPhysicalBox.width).toBeGreaterThanOrEqual(495);
  expect(restoredPhysicalBox.width).toBeLessThanOrEqual(515);

  // Switch to Question 2 (mock_m1_qa_green: display KaTeX printed on Page 1 + prior mistake anti-peek + checkpoints)
  await page.getByRole('button', { name: '2', exact: true }).click();
  await expect(
    page.getByTestId('ink-sheet-question').locator('.katex-display').first(),
  ).toBeVisible();
  await expect(page.locator('.pw-question-pane .pw-stem')).toHaveCount(0);
  await expect(page.locator('.pw-ink-sheet button')).toHaveCount(0);
  await expect(page.getByTestId('anti-peek-banner')).toBeVisible();

  // Verify Warm Paper light palette (#FAF8F3 -> rgb(250, 248, 243))
  const lightPaperRgb = await stage.evaluate((el) => {
    const bg = el.querySelectorAll('canvas')[0];
    const data = bg.getContext('2d').getImageData(6, 6, 1, 1).data;
    return [data[0], data[1], data[2]];
  });
  expect(lightPaperRgb).toEqual([250, 248, 243]);

  // Simulate pen drawing (pointerType: 'pen')
  await drawPenStroke(stage, [
    [90, 95, 0.35],
    [115, 82, 0.65],
    [130, 120, 0.8],
    [122, 175, 0.72],
    [104, 210, 0.5],
  ]);
  await drawPenStroke(stage, [
    [175, 130, 0.55],
    [220, 130, 0.75],
    [265, 130, 0.7],
    [310, 132, 0.45],
  ]);

  await expect(sheet).toHaveAttribute('data-stylus', 'true');
  await expect(sheet).toHaveAttribute('data-strokes', '2');

  // Verify macOS Chrome + Huion L310 quirk: pointermove reporting buttons: 0 still paints full stroke pixels
  const huionPixels = await stage.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const mk = (type, x, y, buttons, pressure) =>
      new globalThis.PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 9,
        pointerType: 'pen',
        button: type === 'pointerdown' ? 0 : -1,
        buttons,
        clientX: rect.left + x,
        clientY: rect.top + y,
        pressure,
      });
    el.dispatchEvent(mk('pointerdown', 340, 120, 1, 0.5));
    el.dispatchEvent(mk('pointermove', 390, 125, 0, 0.65));
    el.dispatchEvent(mk('pointermove', 450, 132, 0, 0.72));
    el.dispatchEvent(mk('pointermove', 520, 140, 0, 0.68));
    el.dispatchEvent(mk('pointerup', 520, 140, 0, 0));
    const committed = el.querySelectorAll('canvas')[1];
    const data = committed
      .getContext('2d')
      .getImageData(
        Math.round(330 * globalThis.devicePixelRatio),
        Math.round(105 * globalThis.devicePixelRatio),
        Math.round(210 * globalThis.devicePixelRatio),
        Math.round(55 * globalThis.devicePixelRatio),
      ).data;
    let nonZero = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] > 0) nonZero += 1;
    return nonZero;
  });
  expect(huionPixels).toBeGreaterThan(100);
  await expect(sheet).toHaveAttribute('data-strokes', '3');
  // Undo the extra Huion regression stroke so downstream baseline counts stay identical
  await page.keyboard.press('z');
  await expect(sheet).toHaveAttribute('data-strokes', '2');

  // Hold Space to pan -> MUST NOT prematurely reveal reference solution
  await page.keyboard.down('Space');
  await expect(page.getByText('抓手平移')).toBeVisible();
  await drawPenStroke(stage, [
    [260, 220],
    [230, 200],
  ]);
  await expect(page.getByText('采分点自查清单')).toHaveCount(0);
  await expect(sheet).toHaveAttribute('data-strokes', '2');
  await page.keyboard.up('Space');
  await expect(page.getByText('抓手平移')).toHaveCount(0);

  // Tap E to toggle eraser, erase second stroke, tap E back, then Z to undo
  await page.keyboard.press('e');
  await expect(sheet).toHaveAttribute('data-tool', /eraser/);
  await drawPenStroke(stage, [
    [220, 120],
    [220, 145],
  ]);
  await expect(sheet).toHaveAttribute('data-strokes', '1');
  await page.keyboard.press('e');
  await expect(sheet).toHaveAttribute('data-tool', 'pen');

  await page.keyboard.press('z');
  await expect(sheet).toHaveAttribute('data-strokes', '2');

  // Use the barrel menu to add a continuation page.
  await addPage(page);
  await expect(sheet).toHaveAttribute('data-page', '2');
  await expect(page.getByTestId('ink-sheet-question')).toHaveCount(0);
  await expect(page.locator('.pw-question-pane .pw-stem')).toBeVisible();
  await drawPenStroke(stage, [
    [100, 120],
    [240, 120],
  ]);
  await expect(sheet).toHaveAttribute('data-strokes', '1');
  await page.keyboard.press('PageUp');
  await expect(page.getByTestId('ink-sheet-question')).toBeVisible();
  await expect(page.locator('.pw-question-pane .pw-stem')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /切入点提示/ })).toHaveCount(0);

  // Tab reveals reference answer + checkpoints & lifts anti-peek guard
  await page.keyboard.press('Tab');
  await expect(page.getByText('采分点自查清单')).toBeVisible();
  await expect(page.getByTestId('anti-peek-banner')).toHaveCount(0);

  // Preset 3 red-pen annotation after reveal
  await page.keyboard.press('3');
  await expect(sheet).toHaveAttribute('data-color', 'accent');
  await drawPenStroke(stage, [
    [155, 220, 0.5],
    [185, 255, 0.78],
    [260, 190, 0.65],
  ]);
  await expect(sheet).toHaveAttribute('data-strokes', '3');

  // Check first two checkpoints and wait for server ink draft save
  const checkboxes = page.locator(
    '.pw-checkpoints-list input[type="checkbox"]',
  );
  await checkboxes.nth(0).check();
  await checkboxes.nth(1).check();
  await expect(page.locator('.pw-ink-save-state')).toHaveCount(0, {
    timeout: 5000,
  });

  // Capture Light (Warm Paper) screenshot
  await page.screenshot({
    path: test.info().outputPath('math-light.png'),
  });

  // Self-grade & submit attempt -> persists immutable vector inkSnapshotId
  await page.getByRole('button', { name: '独立做出' }).click();
  await expect(page.getByRole('button', { name: /下一题/ })).toBeVisible();

  // Reload and return to the same problem -> draft ink AND vector InkSnapshotPreview persist
  await page.reload();
  await page.getByTestId('nav-practice').click();
  await page.getByRole('button', { name: '体验 3 题' }).click();
  await page.getByRole('button', { name: '2', exact: true }).click();
  await expect(sheet).toHaveAttribute('data-strokes', '3');
  await page.keyboard.press('PageDown');
  await expect(sheet).toHaveAttribute('data-strokes', '1');
  await page.keyboard.press('PageUp');

  // Reveal and expand attempt history -> vector InkSnapshotPreview renders crisply
  await page.keyboard.press('Tab');
  await page.getByRole('button', { name: /历史作答与留存/ }).click();
  const previews = page.locator('canvas[data-testid="ink-snapshot-preview"]');
  await expect(previews.first()).toBeVisible();
  const previewBox = await previews.first().boundingBox();
  expect(previewBox.width).toBeGreaterThan(80);
  expect(previewBox.height).toBeGreaterThan(20);
  await expectZeroButtonsOverlappingSheet(page);
  // Switch to Dark (Chalkboard #1D1F1E -> rgb(29, 31, 30)) theme & capture Dark screenshot
  await page.getByRole('button', { name: '切换主题' }).click();
  await expect(page.locator('html')).toHaveClass(/theme-dark/);
  await expect
    .poll(async () =>
      stage.evaluate((el) => {
        const bg = el.querySelectorAll('canvas')[0];
        const data = bg.getContext('2d').getImageData(6, 6, 1, 1).data;
        return `${data[0]},${data[1]},${data[2]}`;
      }),
    )
    .toBe('29,31,30');

  await page.screenshot({
    path: test.info().outputPath('math-dark.png'),
  });

  // Collapse docked review drawer before measuring full-width Focus Mode sheet
  await page.getByTestId('toggle-review-drawer').click();
  await expect(page.locator('.pw-review-drawer')).toHaveCount(0);

  // Toggle Focus Mode (F) -> Portrait 1:1 sheet stays exact ~506x809, 0 buttons inside paper
  await page.keyboard.press('f');
  await expect(page.locator('.pw-runner')).toHaveAttribute(
    'data-focus-mode',
    'true',
  );
  await expect(
    page.getByRole('button', { name: '退出专注 (F)' }),
  ).toBeVisible();
  await expect(page.getByTestId('ink-clear-page')).toHaveCount(0);
  await expect(page.getByTestId('ink-sheet-question')).toBeVisible();
  await expect(sheet).toHaveAttribute('data-physical-scale', '1');
  const focusPhysicalBox = await sheet.boundingBox();
  expect(focusPhysicalBox.width).toBeGreaterThanOrEqual(495);
  expect(focusPhysicalBox.width).toBeLessThanOrEqual(515);
  expect(focusPhysicalBox.height).toBeGreaterThanOrEqual(795);
  expect(focusPhysicalBox.height).toBeLessThanOrEqual(820);
  await expectZeroButtonsOverlappingSheet(page);
  await page.screenshot({
    path: test.info().outputPath('math-focus.png'),
  });
  await page.keyboard.press('t');
  await expect(page.getByTestId('ink-clear-page')).toBeVisible();
  await expectZeroButtonsOverlappingSheet(page);
  // Verify full-bleed inside Focus Mode expands to full viewport cleanly
  await configurePaper(page, /铺满书写区/);
  await expect(sheet).toHaveAttribute('data-sheet-mode', 'fit');
  const focusFitBox = await sheet.boundingBox();
  expect(focusFitBox.width).toBeGreaterThanOrEqual(1420);
  expect(focusFitBox.height).toBeGreaterThanOrEqual(780);
  await expectZeroButtonsOverlappingSheet(page);
  await configurePaper(page, /1:1 实体尺寸/);
  await expect(sheet).toHaveAttribute('data-sheet-mode', 'physical');
  await page.keyboard.press('t');
  await expect(page.getByTestId('ink-clear-page')).toHaveCount(0);
  await page.keyboard.press('f');
  await expect(page.locator('.pw-runner')).toHaveAttribute(
    'data-focus-mode',
    'false',
  );

  // Narrow laptop / split-pane viewport (900x760): zero top-bar overflow
  await page.setViewportSize({ width: 900, height: 760 });
  const narrowMetrics = await page.evaluate(() => {
    const bar = globalThis.document.querySelector('.pw-runner-bar');
    return {
      barOverflow: bar ? bar.scrollWidth - bar.clientWidth : 999,
    };
  });
  expect(narrowMetrics.barOverflow).toBeLessThanOrEqual(1);

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('数学填空题无提示答对后可直接一键跳转同类迁移变式', async ({
  page,
  connectEnglish,
}) => {
  await openDeck(page, connectEnglish);

  // Fill in math blanks without revealing hints -> clean pass surfaces transfer CTA
  await page.getByLabel('填空 1').fill('x');
  await page.getByLabel('填空 2').fill('(e-1)/2');
  await page.getByRole('button', { name: /提交核对/ }).click();

  const transferBtn = page.getByTestId('transfer-variant-btn');
  await expect(transferBtn).toBeVisible();
  await transferBtn.click();

  await expect(page.locator('.pw-runner-title')).toContainText('迁移检验');
  await expect(page.getByTestId('math-ink-board')).toBeVisible();
});

async function openLimitsDeck(page, connectEnglish) {
  await openDeck(page, connectEnglish, '极限与连续');

  await expect(page.getByTestId('math-ink-board')).toBeVisible();
  await expect(page.getByTestId('ink-sheet-question')).toBeVisible();
  await expect(page.getByTestId('ink-choice-answer-slot')).toBeVisible();
}

test('笔悬停在纸张右缘能翻到问答题，可从预览卡返回选择题', async ({
  page,
  connectEnglish,
}) => {
  await openLimitsDeck(page, connectEnglish);
  await configurePaper(page, /1:1 实体尺寸/);
  const previous = page.getByTestId('carousel-prev-card');
  const next = page.getByTestId('carousel-next-card');
  const outgoing = page.locator('.pw-carousel-ghost');
  await expect(next).toBeVisible();
  await expect(previous).toHaveCount(0);

  const sheet = page.getByTestId('ink-sheet');
  const box = await sheet.boundingBox();
  await sheet.dispatchEvent('pointermove', {
    pointerId: 1,
    pointerType: 'pen',
    pressure: 0,
    buttons: 0,
    clientX: box.x + box.width - 4,
    clientY: box.y + box.height / 2,
  });
  await expect(page.locator('.pw-nav-dot.is-current')).toHaveText('2');
  await expect(outgoing).toHaveCount(0);
  await expect(page.getByTestId('ink-sheet-question')).toContainText(
    '高阶的无穷小',
  );
  await expect(previous).toBeVisible();
  await expect(next).toBeVisible();
  await page.screenshot({
    path: test.info().outputPath('math-carousel-q2.png'),
  });

  await previous.click();
  await expect(page.locator('.pw-nav-dot.is-current')).toHaveText('1');
  await expect(outgoing).toHaveCount(0);
  await expect(previous).toHaveCount(0);
  await expect(page.getByTestId('ink-choice-answer-slot')).toBeVisible();
});

test('数学选择题自动隐藏左侧冗余面板，在纸面括号内手写 B 自动识别并核对', async ({
  page,
  connectEnglish,
}) => {
  await openLimitsDeck(page, connectEnglish);
  await expect(page.locator('.pw-ink-sheet button')).toHaveCount(0);
  // Left panel is auto-hidden for clean centered portrait exam paper!
  await expect(page.locator('.pw-question-pane')).toHaveCount(0);
  await expect(page.getByText('在纸面框内手写 A–D 自动识别')).toHaveCount(0);
  await expectZeroButtonsOverlappingSheet(page);

  await page.screenshot({
    path: test.info().outputPath('math-choice.png'),
  });

  // Switch to dark theme and capture clean centered choice carousel
  await page.getByRole('button', { name: '切换主题' }).click();
  await expect(page.locator('html')).toHaveClass(/theme-dark/);
  await page.screenshot({
    path: test.info().outputPath('math-choice-dark.png'),
  });

  // Draw a handwritten "B" directly inside the answer box using pen pointer events
  const stage = page.getByTestId('ink-canvas-stage');
  const stageBox = await stage.boundingBox();
  const slotBox = await page
    .getByTestId('ink-choice-answer-slot')
    .boundingBox();
  const toStage = (fx, fy) => [
    slotBox.x - stageBox.x + slotBox.width * fx,
    slotBox.y - stageBox.y + slotBox.height * fy,
    0.65,
  ];
  await drawPenStroke(stage, [toStage(0.24, 0.14), toStage(0.24, 0.86)]);
  await drawPenStroke(stage, [
    toStage(0.24, 0.14),
    toStage(0.62, 0.16),
    toStage(0.76, 0.3),
    toStage(0.6, 0.48),
    toStage(0.24, 0.49),
  ]);
  await drawPenStroke(stage, [
    toStage(0.24, 0.49),
    toStage(0.68, 0.52),
    toStage(0.8, 0.7),
    toStage(0.66, 0.86),
    toStage(0.24, 0.86),
  ]);

  await expect(page.getByTestId('choice-recognized-letter')).toContainText(
    '识别为 B',
    { timeout: 3000 },
  );

  // Auto-submit opens review feedback automatically
  await expect(page.locator('.pw-review-drawer')).toBeVisible({
    timeout: 4000,
  });
  await expect(page.locator('.pw-answer-status')).toHaveText('选择 B 正确');
});

// CDP runs Chromium's own pen hit testing and pointer capture. Read the result
// independently from the committed raster and the service's persisted vectors.
async function verifyPressureStroke(page, tablet) {
  const { state, trace } = tablet;
  const [w, h, cx, cy] = state.display;
  const paper = await page.getByTestId('ink-canvas-stage').boundingBox();
  const cdp = await page.context().newCDPSession(page);
  const samples = Array.from({ length: 33 }, (_, i) => ({
    x: cx + w * (i / 64 - 0.25),
    y: cy,
    force: 0.1 + i / 40,
  }));
  trace.stroke = { samples, paper };
  const send = (type, sample, pressed) =>
    cdp.send('Input.dispatchMouseEvent', {
      type,
      pointerType: 'pen',
      button: pressed || type === 'mouseReleased' ? 'left' : 'none',
      buttons: pressed ? 1 : 0,
      ...sample,
      force: pressed ? sample.force : 0,
    });
  await send('mouseMoved', samples[0], false);
  await send('mousePressed', samples[0], true);
  for (const sample of samples.slice(1)) await send('mouseMoved', sample, true);
  await send('mouseReleased', samples.at(-1), false);
  await cdp.detach();

  const ink = page.locator('canvas[data-ink-layer=committed]');
  await expect
    .poll(async () => {
      const raster = await ink.evaluate((canvas) => {
        const { width, height } = canvas;
        const data = canvas
          .getContext('2d')
          .getImageData(0, 0, width, height).data;
        let left = width,
          right = -1,
          top = height,
          bottom = -1;
        // Integrate alpha per column so antialiasing counts as fractional width.
        const columns = new Float64Array(width);
        for (let i = 3; i < data.length; i += 4) {
          if (!data[i]) continue;
          const x = (i >> 2) % width,
            y = Math.floor((i >> 2) / width);
          left = Math.min(left, x);
          right = Math.max(right, x);
          top = Math.min(top, y);
          bottom = Math.max(bottom, y);
          columns[x] += data[i] / 255;
        }
        const bandWidth = Math.max(1, Math.floor((right - left) / 5));
        const meanWidth = (start) =>
          columns.slice(start, start + bandWidth).reduce((a, b) => a + b, 0) /
          bandWidth;
        return {
          left,
          right,
          top,
          bottom,
          light: meanWidth(left + bandWidth),
          firm: meanWidth(right - 2 * bandWidth),
          gaps: columns.slice(left, right + 1).filter((value) => value === 0)
            .length,
        };
      });
      trace.stroke.raster = raster;
      return raster.right;
    })
    .toBeGreaterThan(0);
  const { left, right, top, bottom, gaps, light, firm } = trace.stroke.raster;
  expect(firm).toBeGreaterThan(light * 1.1);
  expect(gaps).toBe(0);
  expect(Math.abs(left - w / 4)).toBeLessThan(5);
  expect(Math.abs(right - (3 * w) / 4)).toBeLessThan(5);
  expect(Math.abs((top + bottom) / 2 - h / 2)).toBeLessThan(3);
  await page
    .getByTestId('ink-sheet')
    .screenshot({ path: test.info().outputPath('pressure.png') });

  const url = new globalThis.URL(
    '/api/practice/ink/draft?source=mock&questionId=mock_m1_fill_double_integral',
    page.url(),
  );
  await expect
    .poll(async () => {
      const response = await page.request.get(url.href);
      const { document } = await response.json();
      trace.stroke.strokes = document?.pages.flatMap((p) => p.strokes) ?? [];
      return trace.stroke.strokes.length;
    })
    .toEqual(1);
  const points = trace.stroke.strokes[0].points;
  expect(Math.abs(points[0] - paper.width / 4)).toBeLessThan(3);
  expect(Math.abs(points.at(-3) - paper.width * 0.75)).toBeLessThan(5);
  expect(points.at(-1) - points[2]).toBeGreaterThan(0.25);
}

test('OTD 自动锁板在进入演草纸时锁定、L 切换、1:1 重同步、退出恢复且窄屏无溢出', async ({
  page,
  connectEnglish,
  tablet,
}) => {
  const consoleErrors = [];
  const pageErrors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => {
    pageErrors.push(String(err));
  });

  const { state, trace } = tablet;
  const checkMapping = async (rotation, size) => {
    await expect
      .poll(async () => {
        const paper = await page.getByTestId('ink-sheet').boundingBox();
        const [w, h, x, y] = state.display;
        const actual = {
          paper,
          expected: { rotation, size },
          display: state.display,
          tablet: state.tablet,
        };
        trace.checks.push(actual);
        if (!paper) return 'missing paper';
        const errors = [
          w - paper.width,
          h - paper.height,
          x - w / 2 - paper.x,
          y - h / 2 - paper.y,
          ...(size ? [w - size[0], h - size[1]] : []),
        ];
        actual.deltaPx = errors;
        if (
          errors.some((value) => Math.abs(value) > 2) ||
          state.tablet[4] !== rotation
        )
          return actual;
        return 'aligned';
      })
      .toEqual('aligned');
    expect(state.clipping).toBe(true);
    expect(
      Math.abs(
        state.tablet[0] /
          state.tablet[1] /
          (state.display[0] / state.display[1]) -
          1,
      ),
    ).toBeLessThan(0.016);
  };

  await openDeck(page, connectEnglish);

  const lockToggle = page.getByTestId('ink-otd-toggle');
  await expect(lockToggle).toBeVisible();
  await expect(lockToggle).toContainText('已锁');
  await expect(page.getByTestId('ink-sheet')).toHaveAttribute(
    'data-otd-locked',
    'true',
  );
  await expect(page.getByTestId('ink-sheet')).toHaveAttribute(
    'data-sheet-mode',
    'fit',
  );
  await expect(page.getByTestId('ink-sheet')).toHaveAttribute(
    'data-orientation',
    'landscape',
  );
  await checkMapping(0);
  await verifyPressureStroke(page, tablet);

  // Switch to 1:1 physical mode -> verifies landscape 809x506 and portrait 506x809 with OTD rotation 0 / 90
  await configurePaper(page, /1:1 实体尺寸/);
  await expect(page.getByTestId('ink-sheet')).toHaveAttribute(
    'data-sheet-mode',
    'physical',
  );
  await checkMapping(0, [809, 506]);

  await configurePaper(page, /竖放·线朝上/);
  await expect(page.getByTestId('ink-sheet')).toHaveAttribute(
    'data-orientation',
    'portrait',
  );
  await checkMapping(90, [506, 809]);
  await configurePaper(page, /竖放·线朝下/);
  await checkMapping(270, [506, 809]);
  await configurePaper(page, /竖放·线朝上/);
  await checkMapping(90, [506, 809]);

  // Toggle off and on with L
  await page.keyboard.press('l');
  await expect(lockToggle).toContainText('手绘板');
  await expect.poll(() => state).toEqual(trace.before);

  await page.keyboard.press('l');
  await expect(lockToggle).toContainText('已锁');

  // Switch back to full-bleed mode -> re-locks with new larger sheet rect
  await configurePaper(page, /铺满书写区/);
  await expect(page.getByTestId('ink-sheet')).toHaveAttribute(
    'data-sheet-mode',
    'fit',
  );
  await checkMapping(90);

  // Verify 900x760 narrow viewport has zero overflow even with the OTD badge
  await page.setViewportSize({ width: 900, height: 760 });
  const narrowMetrics = await page.evaluate(() => {
    const bar = globalThis.document.querySelector('.pw-runner-bar');
    const topHud = globalThis.document.querySelector('.pw-ink-hud-top');
    return {
      barOverflow: bar ? bar.scrollWidth - bar.clientWidth : 999,
      topOverflow: topHud ? topHud.scrollWidth - topHud.clientWidth : 999,
    };
  });
  expect(narrowMetrics.barOverflow).toBeLessThanOrEqual(1);
  expect(narrowMetrics.topOverflow).toBeLessThanOrEqual(1);

  // Exiting session restores OTD
  await checkMapping(90);
  await page.getByRole('button', { name: '退出', exact: true }).click();
  await expect(page.getByTestId('practice-dashboard')).toBeVisible();
  await expect.poll(() => state).toEqual(trace.before);

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('OTD 重映射失败撤销锁定提示，L 重试后能正常书写', async ({
  page,
  connectEnglish,
  tablet,
}) => {
  await openDeck(page, connectEnglish);
  const sheet = page.getByTestId('ink-sheet');
  await expect(sheet).toHaveAttribute('data-otd-locked', 'true');
  tablet.failures.push('setdisplayarea');
  const failure = page.waitForResponse(
    (r) => r.url().endsWith('/otd/lock') && r.status() === 502,
  );
  await page.setViewportSize({ width: 1260, height: 800 });
  await failure;
  await expect.poll(() => tablet.state).toEqual(tablet.trace.before);
  await expect(sheet).toHaveAttribute('data-otd-locked', 'false');
  await page.getByTestId('ink-otd-toggle').press('Enter');
  await expect(page.getByTestId('ink-otd-popover')).toContainText(
    '写入 OpenTabletDriver 映射区域失败',
  );
  await page.getByLabel('关闭手绘板设置面板').press('Enter');
  await page.keyboard.press('l');
  await page.keyboard.press('l');
  await expect(sheet).toHaveAttribute('data-otd-locked', 'true');
  await verifyPressureStroke(page, tablet);
});
