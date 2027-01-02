import { expect } from '@playwright/test';
import { Buffer } from 'node:buffer';
import { writeFile } from 'node:fs/promises';
import { test, drawPenStroke, tapSecondaryBarrel } from './tablet-fixture.mjs';

test('英语拼写默认锁板单线书写，二键圆环撤销与提交，并切回键盘解锁', async ({
  page,
  connectEnglish,
  tablet,
  browserErrors,
}, info) => {
  browserErrors.allowConsoleError(/status of 502/);
  await connectEnglish();
  // Keep browser checks deterministic on Linux. Native Vision has a separate test.
  const images = [];
  const submissions = [];
  await page.route('**/api/english/handwriting-ocr', async (route) => {
    images.push(route.request().postDataJSON().pngBase64);
    await route.fulfill({
      json: { text: 'aproach', candidates: [], confidence: 0.9 },
    });
  });
  const item = { id: 'virtual-1', text: 'approach', meaning_zh: '方法' };
  const task = {
    id: 'spelling-1',
    item_id: item.id,
    word_card_item: item,
    skill: 'spelling',
    task_type: 'spelling_input',
    prompt: '方法',
    correct_answer: item.text,
  };
  await page.route('**/api/english/today*', (route) =>
    route.fulfill({
      json: { review_count: 1, skill_counts: { spelling: 1 }, tasks: [task] },
    }),
  );
  await page.route('**/api/english/items/*', (route) =>
    route.fulfill({ json: item }),
  );
  await page.route('**/api/english/pronunciation*', (route) =>
    route.fulfill({
      json: { provider: 'mock', word: item.text, phonetics: [] },
    }),
  );
  await page.route('**/api/english/tasks/*/submit', async (route) => {
    submissions.push(route.request().postDataJSON());
    await route.fulfill({
      json: {
        is_correct: false,
        feedback: '再试一次',
        correct_answer: item.text,
        score_change: -5,
        skill: 'spelling',
        new_skill_score: 49,
        item_status: 'learning',
        retry_required: true,
      },
    });
  });
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('button', { name: '英语练习' })
    .click();
  await page.getByTestId('eng-skill-spelling').click();
  const pad = page.getByTestId('eng-tablet-spelling-pad');
  const frame = pad.getByTestId('eng-pad-frame');
  const sheet = pad.getByTestId('eng-spelling-sheet');
  await expect(pad.getByRole('button', { name: '提交' })).toHaveCount(0);
  await expect(pad.getByRole('button', { name: '不会' })).toHaveCount(0);
  await expect(frame).toHaveAttribute('data-otd-locked', 'true');
  await expect
    .poll(async () => {
      const box = await sheet.boundingBox();
      if (!box) return 'missing sheet';
      const expected = [
        box.width,
        box.height,
        box.x + box.width / 2,
        box.y + box.height / 2,
      ];
      tablet.trace.checks.push({ expected, display: tablet.state.display });
      const delta = expected.map((value, index) =>
        Math.abs(tablet.state.display[index] - value),
      );
      return delta.every((diff) => diff < 2) ? 'aligned' : { expected, delta };
    })
    .toEqual('aligned');
  tablet.failures.push('setdisplayarea');
  const failure = page.waitForResponse(
    (r) => r.url().endsWith('/otd/lock') && r.status() === 502,
  );
  await page.setViewportSize({ width: 995, height: 800 });
  await failure;
  await expect.poll(() => tablet.state).toEqual(tablet.trace.before);
  await expect(frame).toHaveAttribute('data-otd-locked', 'false');
  await expect(pad.getByRole('alert')).toContainText(
    '写入 OpenTabletDriver 映射区域失败',
  );
  await page.keyboard.press('l');
  await expect(frame).toHaveAttribute('data-otd-locked', 'true');
  await expect(pad.getByRole('alert')).toHaveCount(0);
  const surface = sheet.getByTestId('ink-surface');
  await drawPenStroke(surface, [
    [110, 150, 0.3],
    [140, 60, 0.7],
    [170, 150, 0.5],
  ]);
  const result = pad.getByTestId('eng-ocr-recognized-word');
  await expect(result).toHaveText('aproach');
  expect(images).toHaveLength(1);
  expect(images[0]).toMatch(/^data:image\/png;base64,/);
  await writeFile(
    info.outputPath('ocr.png'),
    Buffer.from(images[0].split(',')[1], 'base64'),
  );
  const pixels = await page.evaluate(async (src) => {
    const image = new globalThis.Image();
    image.src = src;
    await image.decode();
    const canvas = globalThis.document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0);
    const { data } = ctx.getImageData(0, 0, image.width, image.height);
    let dark = 0;
    for (let i = 0; i < data.length; i += 4)
      if (data[i] < 128 && data[i + 3] > 128) dark++;
    return { dark, total: image.width * image.height };
  }, images[0]);
  tablet.trace.ocr = pixels;
  expect(pixels.dark).toBeGreaterThan(100);
  expect(pixels.dark).toBeLessThan(pixels.total / 10);

  // Hold pen secondary barrel and flick Left to undo via radial ring.
  const box = await surface.boundingBox();
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await surface.dispatchEvent('pointerdown', {
    pointerType: 'pen',
    pointerId: 51,
    clientX: cx,
    clientY: cy,
    button: 1,
    buttons: 4,
  });
  await expect(pad.getByTestId('eng-radial-menu')).toHaveAttribute(
    'data-radial-mode',
    'holding',
  );
  await surface.dispatchEvent('pointermove', {
    pointerType: 'pen',
    pointerId: 51,
    clientX: cx - 52,
    clientY: cy,
    button: 1,
    buttons: 4,
  });
  await surface.dispatchEvent('pointerup', {
    pointerType: 'pen',
    pointerId: 51,
    clientX: cx - 52,
    clientY: cy,
    button: 1,
    buttons: 0,
  });
  await expect(result).toHaveCount(0);

  // Draw again, tap secondary barrel to pin radial ring, and submit via radial menu.
  await drawPenStroke(surface, [
    [110, 150, 0.3],
    [140, 60, 0.7],
    [170, 150, 0.5],
  ]);
  await expect(result).toHaveText('aproach');
  await tapSecondaryBarrel(surface, { pointerId: 52 });
  await expect(pad.getByTestId('eng-radial-menu')).toHaveAttribute(
    'data-radial-mode',
    'pinned',
  );
  await pad.getByRole('menuitem', { name: '提交拼写' }).click();
  await expect(page.getByTestId('eng-inline-word-card')).toBeVisible();
  expect(submissions).toEqual([{ user_answer: 'aproach' }]);

  await page.getByTitle('切换到键盘输入').click();
  await expect.poll(() => tablet.state).toEqual(tablet.trace.before);
});
