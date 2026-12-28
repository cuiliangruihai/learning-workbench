import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { virtualTablet } from './testing/virtual-tablet.mjs';

const sheet = {
  left: 100,
  top: 50,
  width: 506,
  height: 809,
  tabletRotation: 90,
  clientId: 'ink',
};

function setup(t, options) {
  const dir = mkdtempSync(join(tmpdir(), 'tablet-'));
  const file = join(dir, 'baseline.json');
  const driver = virtualTablet(file);
  const controller = driver.connect(options);
  t.after(() => {
    controller.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { ...driver, file, controller };
}

test('OTD 解锁保留原裁剪开关', async (t) => {
  const { state, controller } = setup(t);
  await controller.lockArea(sheet);
  assert.equal(state.clipping, true);
  await controller.restore();
  assert.equal(state.clipping, false);
});

test('OTD 第二次锁板后恢复最新的手动校准', async (t) => {
  const { state, controller } = setup(t);
  await controller.lockArea(sheet);
  await controller.restore();
  state.display = [1000, 700, 600, 380];
  await controller.lockArea(sheet);
  await controller.restore();
  assert.deepEqual(state.display, [1000, 700, 600, 380]);
});

test('OTD 显示区写入失败后立即回滚已写入的旋转和裁剪', async (t) => {
  const { state, controller, failures, file } = setup(t);
  const before = globalThis.structuredClone(state);
  failures.push('setdisplayarea');
  await assert.rejects(controller.lockArea(sheet), { status: 502 });
  assert.deepEqual(state, before);
  assert.equal(existsSync(file), false);
});

test('OTD 关闭时恢复失败保留恢复文件，新进程重试', async (t) => {
  const { state, connect, controller, failures, file } = setup(t);
  const before = globalThis.structuredClone(state);
  await controller.lockArea(sheet);
  failures.push('setdisplayarea');
  controller.close();
  assert.ok(existsSync(file));
  const next = connect();
  t.after(() => next.close());
  await next.getStatus({ refresh: true });
  assert.deepEqual(state, before);
  assert.equal(existsSync(file), false);
});

test('OTD 租约过期后自动恢复，其他页面不能续租', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1000 });
  const { controller, state } = setup(t, {
    now: () => Date.now(),
    leaseMs: 100,
    watchdogMs: 10,
  });
  const before = globalThis.structuredClone(state);
  await controller.lockArea(sheet);
  t.mock.timers.tick(80);
  controller.heartbeat({ clientId: sheet.clientId });
  t.mock.timers.tick(50);
  assert.ok((await controller.getStatus()).locked);
  controller.heartbeat({ clientId: 'other' });
  t.mock.timers.tick(60);
  assert.equal((await controller.getStatus({ refresh: true })).locked, false);
  assert.deepEqual(state, before);
});

test('OTD 等比裁剪、旋转、窗口移动及重启不改变原校准', async (t) => {
  const { controller, state } = setup(t);
  state.tablet = [160, 100, 80.25, 50.75, 0];
  const before = globalThis.structuredClone(state);
  for (const tabletRotation of [0, 90, 270, 0]) {
    for (const [width, height] of [
      [800, 500],
      [451, 720],
      [960, 540],
      [700, 700],
    ]) {
      const input = {
        ...sheet,
        tabletRotation,
        width,
        height,
        lockAspectRatio: true,
      };
      const status = await controller.lockArea(input);
      assert.deepEqual(state.display, [
        width,
        height,
        Math.round(100 + width / 2),
        Math.round(50 + height / 2),
      ]);
      assert.equal(status.baselineTabletArea.width, 160);
      assert.equal(state.tablet[4], tabletRotation);
      const [w, h] = state.tablet;
      assert.ok(
        Math.abs(w / h / (width / height) - 1) < 0.016,
        JSON.stringify({ input, actual: state }),
      );
    }
  }
  await controller.restartDaemon();
  assert.deepEqual(state, before);
});

test('OTD 写入和回滚连续失败后重试仍能恢复最初的设置', async (t) => {
  const { controller, state, failures, file } = setup(t);
  const before = globalThis.structuredClone(state);
  failures.push('setdisplayarea', 'setdisplayarea');
  await assert.rejects(controller.lockArea(sheet), { status: 502 });
  assert.ok(existsSync(file));
  await controller.lockArea(sheet);
  await controller.restore();
  assert.deepEqual(state, before);
});

test('OTD 驱动失联仍能重启，重连后完成恢复', async (t) => {
  const { controller, state, failures } = setup(t);
  const before = globalThis.structuredClone(state);
  await controller.lockArea(sheet);
  failures.push('setdisplayarea');
  await controller.restartDaemon();
  assert.deepEqual(state, before);
});
