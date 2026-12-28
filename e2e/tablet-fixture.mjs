import { stripVTControlCharacters } from 'node:util';
import { expect } from '@playwright/test';
import { test as base } from './fixtures.mjs';
import { writeFile } from 'node:fs/promises';
import { virtualTablet } from '../server/testing/virtual-tablet.mjs';

export const test = base.extend({
  tablet: async ({ page }, use, info) => {
    const driver = virtualTablet(info.outputPath('baseline.json'));
    const trace = {
      before: globalThis.structuredClone(driver.state),
      calls: driver.calls,
      requests: [],
      responses: [],
      checks: [],
      errors: [],
    };
    page.on('pageerror', (error) =>
      trace.errors.push(error.stack ?? error.message),
    );
    page.on('request', (request) => {
      if (request.url().includes('/api/practice/otd/')) {
        const body = request.postDataJSON() ?? {};
        delete body.clientId;
        trace.requests.push({ url: request.url().split('/otd/')[1], body });
      }
    });
    page.on('response', (response) => {
      if (response.url().includes('/api/practice/otd/')) {
        trace.responses.push({
          url: response.url().split('/otd/')[1],
          status: response.status(),
        });
      }
    });
    try {
      await use({ ...driver, controller: driver.connect(), trace });
    } finally {
      trace.after = driver.state;
      trace.test = info.title;
      trace.location = info.file + ':' + info.line;
      if (info.error?.message)
        trace.failure = stripVTControlCharacters(info.error.message);
      await writeFile(
        info.outputPath('tablet.json'),
        JSON.stringify(trace, null, 2),
      );
    }
    expect(trace.errors).toEqual([]);
  },
});

export async function drawPenStroke(stage, relPoints, extra = {}) {
  await stage.evaluate(
    (el, { pts, pointerType, buttons, button, shiftKey }) => {
      const rect = el.getBoundingClientRect();
      const makeEv = (type, [rx, ry, p = 0.65], isEnd = false) =>
        new globalThis.PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerId: 1,
          pointerType: pointerType ?? 'pen',
          button: button ?? 0,
          buttons: isEnd ? 0 : (buttons ?? 1),
          clientX: rect.left + rx,
          clientY: rect.top + ry,
          pressure: isEnd ? 0 : p,
          shiftKey: Boolean(shiftKey),
        });
      el.dispatchEvent(makeEv('pointerdown', pts[0]));
      for (let i = 1; i < pts.length; i += 1) {
        el.dispatchEvent(makeEv('pointermove', pts[i]));
      }
      el.dispatchEvent(makeEv('pointerup', pts[pts.length - 1], true));
    },
    { pts: relPoints, ...extra },
  );
}
