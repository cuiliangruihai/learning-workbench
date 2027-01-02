import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { promisify } from 'node:util';
import {
  DEFAULT_MAPPER_CORE,
  DEFAULT_MAPPER_SOURCE,
} from './practice/mac-tablet-mapper.mjs';
import { swiftToolchainFingerprint } from './swift-service.mjs';

const execFileAsync = promisify(execFile);

const REPLAY_SOURCE = 'server/testing/tablet-replay.swift';
const QUICK_INK_LOCK_SOURCES = [
  'apps/quick-ink/macos/TabletLockManager.swift',
  'apps/quick-ink/tests/main.swift',
];

function swiftCacheDir() {
  const dir = existsSync('node_modules')
    ? 'node_modules/.cache/workbench/swift'
    : join(tmpdir(), 'workbench-swift-cache');
  mkdirSync(dir, { recursive: true });
  return dir;
}

function buildCachedSwiftBinary({ prefix, sources, extraArgs = [], preCheck }) {
  const hash = createHash('sha256')
    .update(swiftToolchainFingerprint())
    .update('\0')
    .update(extraArgs.join('\0'));
  for (const file of sources) {
    hash.update('\0').update(file).update('\0').update(readFileSync(file));
  }
  const binary = join(
    swiftCacheDir(),
    `${prefix}-${hash.digest('hex').slice(0, 16)}`,
  );
  if (process.env.WORKBENCH_FORCE_BUILD !== '1' && existsSync(binary)) {
    return binary;
  }

  preCheck?.();
  const tmpBinary = `${binary}.${process.pid}.${Date.now()}.tmp`;
  try {
    execFileSync('swiftc', [...extraArgs, ...sources, '-o', tmpBinary], {
      timeout: 30000,
    });
    renameSync(tmpBinary, binary);
  } catch (error) {
    rmSync(tmpBinary, { force: true });
    throw error;
  }
  return binary;
}

function buildCachedReplayBinary() {
  return buildCachedSwiftBinary({
    prefix: 'tablet-replay',
    sources: [DEFAULT_MAPPER_CORE, DEFAULT_MAPPER_SOURCE, REPLAY_SOURCE],
    extraArgs: ['-D', 'TABLET_REPLAY'],
    preCheck: () =>
      execFileSync(
        'swiftc',
        ['-typecheck', DEFAULT_MAPPER_CORE, DEFAULT_MAPPER_SOURCE],
        { timeout: 30000 },
      ),
  });
}

function buildCachedQuickInkLockBinary() {
  return buildCachedSwiftBinary({
    prefix: 'quick-ink-lock',
    sources: QUICK_INK_LOCK_SOURCES,
  });
}

describe('tablet native macOS checks', { concurrency: true }, () => {
  test(
    'macOS 蓝牙笔离线回放',
    { skip: process.platform !== 'darwin' && '需要 macOS Swift SDK' },
    async (t) => {
      const binary = buildCachedReplayBinary();
      const hover = { x: 4000, y: 7500, pressure: 0, buttons: 0 };
      const makeTrace = (samples, config = {}) => ({
        left: -900,
        top: 100,
        width: 800,
        height: 500,
        maxX: 16000,
        maxY: 10000,
        rotation: 0,
        lockAspectRatio: false,
        ...config,
        samples,
      });

      const orientationCases = [
        [
          16000,
          10000,
          [
            [-700, 475],
            [-700, 225],
            [-300, 475],
          ],
        ],
        [
          10000,
          16000,
          [
            [-300, 475],
            [-700, 475],
            [-300, 225],
          ],
        ],
      ];
      const orientationTraces = [];
      for (const [maxX, maxY] of orientationCases) {
        for (const rotation of [0, 90, 270]) {
          orientationTraces.push(
            makeTrace([{ ...hover, x: maxX / 4, y: maxY * 0.75 }], {
              maxX,
              maxY,
              rotation,
            }),
          );
        }
      }

      const circle = Array.from({ length: 64 }, (_, i) => ({
        ...hover,
        x: 8000 + 3000 * Math.cos((i * Math.PI) / 32),
        y: 5000 + 3000 * Math.sin((i * Math.PI) / 32),
      }));
      const circleTrace = makeTrace(
        [...circle, { ...hover, x: 18000, y: -100 }],
        {
          width: 600,
          height: 600,
          lockAspectRatio: true,
        },
      );
      const pressureTrace = makeTrace([
        hover,
        { ...hover, buttons: 1, pressure: 1024, tiltX: -45, tiltY: 45 },
        { ...hover, x: 8000, buttons: 1, pressure: 5000 },
        { ...hover, inRange: false },
      ]);
      const sideReleaseTraces = [2, 4].map((side) =>
        makeTrace(
          [side, side | 1, 1, 0].map((buttons) => ({ ...hover, buttons })),
        ),
      );
      const sideOutOfRangeTraces = [2, 4].map((buttons) =>
        makeTrace([{ ...hover, buttons }, { ...hover, inRange: false }, hover]),
      );

      const allTraces = [
        ...orientationTraces,
        circleTrace,
        pressureTrace,
        ...sideReleaseTraces,
        ...sideOutOfRangeTraces,
      ];
      const rawOutput = execFileSync(binary, {
        input: JSON.stringify(allTraces),
        encoding: 'utf8',
        timeout: 15000,
      });
      const batches = [];
      let currentBatch = [];
      for (const line of rawOutput.trim().split('\n')) {
        if (!line) continue;
        const item = JSON.parse(line);
        if (item.batchEnd) {
          batches.push(currentBatch);
          currentBatch = [];
        } else {
          currentBatch.push(item);
        }
      }
      assert.equal(batches.length, allTraces.length);
      let cursor = 0;

      await t.test('横板和原生竖板，三种摆放方向和负坐标屏幕', () => {
        for (const [maxX, maxY, expected] of orientationCases) {
          for (const [index, rotation] of [0, 90, 270].entries()) {
            const [point] = batches[cursor++];
            assert.deepEqual(
              [point.x, point.y],
              expected[index],
              JSON.stringify({ maxX, maxY, rotation, point }),
            );
          }
        }
      });

      await t.test('等比映射画圆，横纵半径相等，越界点留在纸面', () => {
        const points = [...batches[cursor++]];
        assert.equal(points.length, 65);
        const last = points.pop();
        assert.ok(
          last.x >= -301 && last.x < -300 && last.y === 100,
          JSON.stringify(last),
        );
        for (const { x, y } of points)
          assert.ok(
            Math.abs(Math.hypot(x + 600, y - 400) - 180) < 0.01,
            JSON.stringify({ x, y }),
          );
      });

      await t.test('悬停、落笔、拖动、离板的压感和倾斜', () => {
        const events = batches[cursor++];
        assert.deepEqual(
          events.map((e) => [e.type, e.pressure, e.buttons]),
          [
            [5, 0, 0],
            [1, 0.25, 1],
            [6, 1, 1],
            [2, 0, 0],
          ],
        );
        assert.deepEqual([events[1].tiltX, events[1].tiltY], [-0.5, 0.5]);
        assert.equal(events[3].x, events[2].x);
      });

      await t.test('笔尖落下时松开侧键，两个按键都有对应的释放事件', () => {
        for (const [, down, up] of [
          [2, 3, 4],
          [4, 25, 26],
        ]) {
          const events = batches[cursor++];
          const types = events.map((e) => e.type);
          assert.deepEqual(
            types.filter((type) => type === down || type === up),
            [down, up],
            JSON.stringify(events),
          );
          assert.deepEqual(
            types.filter((type) => type === 1 || type === 2),
            [1, 2],
          );
        }
      });

      await t.test('侧键按住离板，重新靠近后不再拖动', () => {
        for (const [, down, up] of [
          [2, 3, 4],
          [4, 25, 26],
        ]) {
          const events = batches[cursor++];
          assert.deepEqual(
            events.map((e) => e.type),
            [down, up, 5],
            JSON.stringify(events),
          );
        }
      });
    },
  );

  test(
    'QuickInk 锁区被覆盖后自动恢复，收起和退出时还原本次原始映射',
    { skip: process.platform !== 'darwin' && '需要 macOS Swift SDK' },
    async () => {
      const binary = buildCachedQuickInkLockBinary();
      await execFileAsync(binary, { timeout: 10000 });
    },
  );
});
