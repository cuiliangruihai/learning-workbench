import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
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
import test from 'node:test';
import {
  DEFAULT_MAPPER_CORE,
  DEFAULT_MAPPER_SOURCE,
} from './practice/mac-tablet-mapper.mjs';

const REPLAY_SOURCE = 'server/testing/tablet-replay.swift';

function buildCachedReplayBinary() {
  const swiftVersion = execFileSync('swiftc', ['--version'], {
    encoding: 'utf8',
    timeout: 15000,
  }).trim();
  const hash = createHash('sha256')
    .update(swiftVersion)
    .update('\0')
    .update(readFileSync(DEFAULT_MAPPER_CORE))
    .update('\0')
    .update(readFileSync(DEFAULT_MAPPER_SOURCE))
    .update('\0')
    .update(readFileSync(REPLAY_SOURCE))
    .digest('hex')
    .slice(0, 16);
  const cacheDir = existsSync('node_modules')
    ? 'node_modules/.cache/workbench/swift'
    : join(tmpdir(), 'workbench-swift-cache');
  mkdirSync(cacheDir, { recursive: true });
  const binary = join(cacheDir, `tablet-replay-${hash}`);
  if (existsSync(binary)) return binary;

  execFileSync(
    'swiftc',
    ['-typecheck', DEFAULT_MAPPER_CORE, DEFAULT_MAPPER_SOURCE],
    { timeout: 30000 },
  );
  const tmpBinary = `${binary}.${process.pid}.${Date.now()}.tmp`;
  try {
    execFileSync(
      'swiftc',
      [
        '-D',
        'TABLET_REPLAY',
        DEFAULT_MAPPER_CORE,
        DEFAULT_MAPPER_SOURCE,
        REPLAY_SOURCE,
        '-o',
        tmpBinary,
      ],
      { timeout: 30000 },
    );
    renameSync(tmpBinary, binary);
  } catch (error) {
    rmSync(tmpBinary, { force: true });
    throw error;
  }
  return binary;
}

test(
  'macOS 蓝牙笔离线回放',
  { skip: process.platform !== 'darwin' && '需要 macOS Swift SDK' },
  async (t) => {
    const binary = buildCachedReplayBinary();
    const hover = { x: 4000, y: 7500, pressure: 0, buttons: 0 };
    function replay(samples, config = {}) {
      const input = {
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
      };
      const output = execFileSync(binary, {
        input: JSON.stringify(input),
        encoding: 'utf8',
        timeout: 15000,
      });
      return output
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    }

    await t.test('横板和原生竖板，三种摆放方向和负坐标屏幕', () => {
      for (const [maxX, maxY, expected] of [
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
      ]) {
        for (const [index, rotation] of [0, 90, 270].entries()) {
          const [point] = replay([{ ...hover, x: maxX / 4, y: maxY * 0.75 }], {
            maxX,
            maxY,
            rotation,
          });
          assert.deepEqual(
            [point.x, point.y],
            expected[index],
            JSON.stringify({ maxX, maxY, rotation, point }),
          );
        }
      }
    });

    await t.test('等比映射画圆，横纵半径相等，越界点留在纸面', () => {
      const circle = Array.from({ length: 64 }, (_, i) => ({
        ...hover,
        x: 8000 + 3000 * Math.cos((i * Math.PI) / 32),
        y: 5000 + 3000 * Math.sin((i * Math.PI) / 32),
      }));
      const points = replay([...circle, { ...hover, x: 18000, y: -100 }], {
        width: 600,
        height: 600,
        lockAspectRatio: true,
      });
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
      const events = replay([
        hover,
        { ...hover, buttons: 1, pressure: 1024, tiltX: -45, tiltY: 45 },
        { ...hover, x: 8000, buttons: 1, pressure: 5000 },
        { ...hover, inRange: false },
      ]);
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
      for (const [side, down, up] of [
        [2, 3, 4],
        [4, 25, 26],
      ]) {
        const events = replay(
          [side, side | 1, 1, 0].map((buttons) => ({ ...hover, buttons })),
        );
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
      for (const [buttons, down, up] of [
        [2, 3, 4],
        [4, 25, 26],
      ]) {
        const events = replay([
          { ...hover, buttons },
          { ...hover, inRange: false },
          hover,
        ]);
        assert.deepEqual(
          events.map((e) => e.type),
          [down, up, 5],
          JSON.stringify(events),
        );
      }
    });
  },
);
