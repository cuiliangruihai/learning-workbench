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

test('OTD 遇 0xE00002C5 卡住未识别时自动 detect 恢复，持续失败按冷却时间提示', async (t) => {
  const { createOtdController } = await import('./practice/otd.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'tablet-detect-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let clock = 1000;
  let detectCalls = 0;
  let recoverOnDetect = true;
  let logOut = `[Detect:Info]\tSearching for tablets...
[DeviceIOException:Debug]\tFailed to open USB device: 0xE00002C5
[Detect:Info]\tNo tablets were detected.`;
  const controller = createOtdController({
    enabled: true,
    baselineFile: join(dir, 'baseline.json'),
    consolePath: '/virtual/otd',
    watchdogMs: 0,
    detectCooldownMs: 15_000,
    now: () => clock,
    existsSync: () => true,
    measureDisplays: async () => [],
    detectBluetoothTablet: async () => null,
    nativeMapper: null,
    runCommand: async (_, args) => {
      switch (args[0]) {
        case 'getallsettings':
          return `--- Profile for 'Virtual L310' ---
Output Mode: 'Absolute Mode'
Display area: [1280x720@<640, 360>:0°]
Tablet area: [160x100@<80, 50>:0°]
Area clipping: True`;
        case 'listdisplays':
          return '0: Display 0 (1280x720@<0, 0>)';
        case 'getcurrentlog':
          return logOut;
        case 'detect':
          detectCalls += 1;
          if (recoverOnDetect) {
            logOut += `\n[Detect:Info]\tSearching for tablets...\n[Detect:Info]\tFound tablet 'Virtual L310'`;
          }
          return '';
        default:
          return '';
      }
    },
  });
  t.after(() => controller.close());

  const recovered = await controller.getStatus();
  assert.equal(recovered.available, true);
  assert.equal(recovered.connectionMode, 'usb');
  assert.equal(recovered.error, null);
  assert.equal(detectCalls, 1);

  recoverOnDetect = false;
  logOut = `[Detect:Info]\tSearching for tablets...
[DeviceIOException:Debug]\tFailed to open USB device: 0xE00002C5
[Detect:Info]\tNo tablets were detected.`;
  clock += 20_000;
  const persistent = await controller.getStatus({ refresh: true });
  assert.equal(persistent.available, false);
  assert.match(persistent.error, /0xE00002C5/);
  assert.equal(detectCalls, 2);

  clock += 5_000;
  await controller.getStatus();
  assert.equal(detectCalls, 2);

  clock += 15_000;
  const retried = await controller.getStatus();
  assert.equal(detectCalls, 3);
  assert.match(retried.error, /0xE00002C5/);
});

test('OTD 显示器测量按 TTL 缓存并在强制刷新或拓扑变更时失效，且反向扫描大日志与截断尾缓冲', async (t) => {
  const { createOtdController, runOtdTailCommand } =
    await import('./practice/otd.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'tablet-cache-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let clock = 1000;
  let displayReads = 0;
  let displayWidth = 1280;
  const controller = createOtdController({
    enabled: true,
    baselineFile: join(dir, 'baseline.json'),
    consolePath: '/virtual/otd',
    watchdogMs: 0,
    displayCacheTtlMs: 30_000,
    now: () => clock,
    existsSync: () => true,
    measureDisplays: async () => {
      displayReads += 1;
      return [
        {
          x: 0,
          y: 0,
          width: displayWidth,
          height: 720,
          mmWidth: 320,
          mmHeight: 180,
          pxPerMm: 4,
          isMain: true,
        },
      ];
    },
    detectBluetoothTablet: async () => null,
    nativeMapper: null,
    runCommand: async (_, args) => {
      if (args[0] === 'getallsettings') {
        return `--- Profile for 'Virtual L310' ---
Output Mode: 'Absolute Mode'
Display area: [${displayWidth}x720@<640, 360>:0°]
Tablet area: [160x100@<80, 50>:0°]
Area clipping: True`;
      }
      if (args[0] === 'listdisplays') {
        return `0: Display 0 (${displayWidth}x720@<0, 0>)`;
      }
      if (args[0] === 'getcurrentlog') {
        return "[Detect:Info]\tFound tablet 'Virtual L310'";
      }
      return '';
    },
  });
  t.after(() => controller.close());

  await controller.getStatus();
  assert.equal(displayReads, 1);

  // Within TTL, locking reuses cached hostDisplays without re-running measureDisplays.
  clock += 5_000;
  await controller.lockArea({
    left: 10,
    top: 10,
    width: 400,
    height: 300,
    clientId: 'c1',
  });
  assert.equal(displayReads, 1);

  // Topology change invalidates cached hostDisplays immediately on next inspect.
  await controller.restore();
  displayWidth = 1920;
  await controller.lockArea({
    left: 10,
    top: 10,
    width: 400,
    height: 300,
    clientId: 'c1',
  });
  assert.equal(displayReads, 2);

  // Explicit refresh=true also forces display re-measurement.
  await controller.getStatus({ refresh: true });
  assert.equal(displayReads, 3);

  // Tail command retains only the trailing window of large stdout without maxBuffer errors.
  const tail = await runOtdTailCommand(
    process.execPath,
    ['-e', "process.stdout.write('A'.repeat(300000) + 'TAIL_MARKER\\n')"],
    3000,
  );
  assert.ok(tail.endsWith('TAIL_MARKER\n'));
  assert.ok(Buffer.byteLength(tail, 'utf8') <= 256 * 1024);
  await assert.rejects(
    runOtdTailCommand(process.execPath, ['-e', 'process.exit(2)'], 3000),
    /exited with code 2/,
  );
});
