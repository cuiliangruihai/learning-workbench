import { mkdir, readFile, rmdir, stat, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import {
  listen,
  readConfig,
  saveConfig,
  startWorkbench,
} from './testing/http.mjs';
import { describe, test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { normalizeToday } from './projects.mjs';

const today = {
  review_count: 225,
  new_item_count: 0,
  review_item_count: 230,
  overdue_review_count: 1997,
  skill_counts: {
    reading: 169,
    listening: 40,
    speaking: 10,
    spelling: 6,
    usage: 0,
  },
  plan_progress: {
    today_items: { completed: 5, total: 230 },
    today_prompts: { completed: 10, total: 235 },
  },
  course_tasks: { pending_card_count: 3 },
};

test('技能与课程卡分开显示，待练和完成度仍使用英语项目口径', () => {
  const result = normalizeToday(today);
  assert.equal(result.pending, 225);
  assert.equal(result.completed, 5);
  assert.equal(result.total, 230);
  assert.equal(result.percent, 2);
  assert.deepEqual(
    result.skills.map((s) => s.label + ':' + s.count),
    ['阅读:169', '听力:40', '口语:10', '拼写:6', '课程卡:3'],
  );
  assert.throws(() => normalizeToday({ ...today, review_count: -1 }));
});

describe('workbench HTTP & config endpoints', { concurrency: true }, () => {
  for (const { reason, headers, url, status } of [
    {
      reason: '跨站写入',
      headers: { origin: 'http://localhost:4321' },
      status: 403,
    },
    { reason: '非本机网址', url: 'https://example.org/', status: 400 },
    {
      reason: 'JSON Patch',
      headers: { 'content-type': 'application/json-patch+json' },
      status: 403,
    },
  ]) {
    test('拒绝' + reason + '并保留原设置', async (t) => {
      const { base } = await startWorkbench(t);
      const initial = await readConfig(base);
      const updated = structuredClone(initial);
      updated.projects.math.url = url ?? 'http://localhost:4321/';
      const response = await saveConfig(base, updated, headers);
      assert.equal(response.status, status);
      assert.ok((await response.json()).error.trim());
      assert.deepEqual(await readConfig(base), initial);
    });
  }

  test(
    '缺少内容类型时拒绝保存，返回可显示的错误',
    { concurrency: true },
    async (t) => {
      const { base } = await startWorkbench(t);
      const body = Buffer.from(JSON.stringify(await readConfig(base)));
      const result = await fetch(base + '/api/config', {
        method: 'PUT',
        headers: { origin: base },
        body,
      });
      assert.equal(result.status, 403);
      assert.ok((await result.json()).error.trim());
    },
  );

  test(
    '配置版本、字段或地址无效时说明原因，不覆盖已保存的设置',
    { concurrency: true },
    async (t) => {
      const { base } = await startWorkbench(t);
      const saved = await readConfig(base);
      saved.projects.computer.url = 'https://localhost:8443/';
      assert.equal((await saveConfig(base, saved)).status, 200);
      const { projects } = saved;
      const change = (patch) => ({
        ...saved,
        projects: { ...projects, ...patch },
      });
      const math = (url) => change({ math: { url } });
      const api = (suffix) =>
        change({
          english: {
            ...projects.english,
            apiUrl: 'http://localhost:4321/' + suffix,
          },
        });

      for (const [input, reason] of [
        [null, /配置/],
        [{ ...saved, version: 2 }, /配置/],
        [{ ...saved, extra: true }, /配置/],
        [{ version: 1 }, /配置/],
        [change({ extra: { url: '' } }), /配置/],
        [change({ math: undefined }), /三个项目/],
        [change({ math: undefined, other: { url: '' } }), /三个项目/],
        [change({ math: null }), /配置/],
        [change({ math: 42 }), /配置/],
        [change({ math: { url: '', apiUrl: '' } }), /配置/],
        [math(42), /网址/],
        [math('localhost'), /http/],
        [math('http://localhost/'.padEnd(2049, 'x')), /网址/],
        [math('http://localhost:4321/' + '📘'.repeat(169)), /过长/],
        [api('today'), /API/],
        [api('?day=1'), /API/],
        [api('#today'), /API/],
      ]) {
        const result = await saveConfig(base, input);
        assert.equal(result.status, 400, JSON.stringify(input));
        assert.match(
          (await result.json()).error,
          reason,
          JSON.stringify(input),
        );
        assert.deepEqual(await readConfig(base), saved);
      }
    },
  );

  test(
    '重启后保留连接设置，静态资源路由不公开配置文件',
    { concurrency: true },
    async (t) => {
      const { base, restart } = await startWorkbench(t);
      const config = await readConfig(base);
      assert.deepEqual(config, {
        version: 1,
        projects: {
          english: {
            url: 'http://127.0.0.1:5173/',
            apiUrl: 'http://127.0.0.1:5174/',
          },
          math: { url: '' },
          computer: { url: '' },
        },
      });
      config.projects.math.url = 'http://localhost:4321/'.padEnd(2048, 'x');
      const input = structuredClone(config);
      // Addresses pasted from rich text can include full-width and non-breaking spaces.
      input.projects.english.url =
        '\u3000' + config.projects.english.url + '\u00a0';
      input.projects.computer.url = '   ';
      const saved = await saveConfig(base, input, {
        'content-type': 'Application/JSON ; charset=utf-8',
      });
      assert.equal(saved.status, 200);
      const next = await restart();
      assert.deepEqual(await readConfig(next), config);
      assert.equal((await fetch(next + '/connections.json')).status, 404);
      assert.equal((await fetch(next + '/work/connections.json')).status, 404);
    },
  );

  test(
    '分别核对项目身份和英语 API，网页不匹配时仍显示任务',
    { concurrency: true },
    async (t) => {
      const { base } = await startWorkbench(t);
      const stub = createServer((req, res) => {
        if (req.url === '/api/practice/today?include_tasks=false') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify(today));
        } else {
          res.writeHead(200, { 'content-type': 'text/html' });
          res.end('<title>纸上 · 数学作答</title>');
        }
      });
      t.after(() => stub[Symbol.asyncDispose]());
      const service = await listen(stub);
      const config = await readConfig(base);
      config.projects.english = { url: service, apiUrl: service };
      config.projects.math = { url: service };
      assert.equal((await saveConfig(base, config)).status, 200);

      const state = async (id) => {
        const response = await fetch(base + '/api/projects/' + id);
        assert.equal(response.status, 200);
        return response.json();
      };
      const english = await state('english');
      assert.equal(english.availability.status, 'mismatch');
      assert.equal(english.today.status, 'available');
      assert.equal(english.today.data.pending, 225);
      assert.equal(english.today.data.completed, 5);
      assert.equal(english.today.data.total, 230);
      assert.equal((await state('math')).availability.status, 'available');
      assert.equal(
        (await state('computer')).availability.status,
        'unconfigured',
      );
    },
  );

  test(
    '并发保存的每个请求返回自己的配置，重启后保留最后生效的完整版本',
    { concurrency: true },
    async (t) => {
      const { base, restart } = await startWorkbench(t);
      const initial = await readConfig(base);
      const versions = Array.from({ length: 6 }, (_, index) => {
        const config = structuredClone(initial);
        config.projects.math.url = 'http://localhost:4321/math/' + index;
        config.projects.computer.url =
          'http://localhost:4321/computer/' + index;
        return config;
      });
      const results = await Promise.all(
        versions.map((config) => saveConfig(base, config)),
      );
      for (const [index, result] of results.entries()) {
        assert.equal(result.status, 200);
        assert.deepEqual(await result.json(), versions[index]);
      }
      // HTTP arrival order is unconstrained. A mixed or lost version is always wrong.
      const current = await readConfig(base);
      assert.ok(
        versions.some((version) => isDeepStrictEqual(version, current)),
      );
      assert.deepEqual(await readConfig(await restart()), current);
    },
  );

  test(
    '原始输入过长时即使去掉空白后很短也拒绝保存',
    { concurrency: true },
    async (t) => {
      const { base } = await startWorkbench(t);
      const input = await readConfig(base);
      input.projects.math.url = 'http://localhost/'.padEnd(2049);
      assert.equal((await saveConfig(base, input)).status, 400);
    },
  );

  test(
    '损坏的配置文件保留原样，不能静默重置为默认设置',
    { concurrency: true },
    async (t) => {
      const { configFile, restart } = await startWorkbench(t);
      await writeFile(configFile, '{');
      await assert.rejects(restart(), (error) => {
        assert.match(error.message, /连接配置无法读取/);
        assert.ok(error.cause instanceof SyntaxError);
        return true;
      });
      assert.equal(await readFile(configFile, 'utf8'), '{');
    },
  );

  test(
    '保存遇到文件系统错误时保留旧配置，修复后可以继续保存',
    { concurrency: true },
    async (t) => {
      const { base, configFile } = await startWorkbench(t);
      const before = await readConfig(base);
      const input = structuredClone(before);
      input.projects.math.url = 'http://localhost:1234/';
      await mkdir(configFile + '.tmp');
      const failure = await saveConfig(base, input);
      assert.equal(failure.status, 500);
      assert.match((await failure.json()).error, /权限/);
      assert.deepEqual(await readConfig(base), before);
      await rmdir(configFile + '.tmp');
      assert.equal((await saveConfig(base, input)).status, 200);
      assert.deepEqual(await readConfig(base), input);
      if (process.platform !== 'win32')
        assert.equal((await stat(configFile)).mode & 0o077, 0);
    },
  );

  test(
    '健康检查、桌面端只读跨域与静态资源的请求边界',
    { concurrency: true },
    async (t) => {
      const { base, assetDir } = await startWorkbench(t);
      const get = (path, method = 'GET') =>
        fetch(base + path, {
          method,
          headers: { origin: 'tauri://localhost' },
        });
      assert.deepEqual(await (await get('/api/health')).json(), {
        ok: true,
        app: 'learning-workbench',
      });
      assert.equal(
        (await get('/api/config')).headers.get('access-control-allow-origin'),
        null,
      );
      assert.equal(
        (await get('/api/projects/math')).headers.get(
          'access-control-allow-origin',
        ),
        'tauri://localhost',
      );
      assert.equal((await get('/api/projects/unknown')).status, 404);
      await writeFile(assetDir + '/index.html', 'home');
      await mkdir(assetDir + '/assets');
      await writeFile(assetDir + '/assets/test.js', 'ok');
      const home = await get('/');
      assert.equal(home.headers.get('cache-control'), 'no-cache');
      assert.equal(await home.text(), 'home');
      await writeFile(assetDir + '/assets/index-a_2-xYz9.js', 'bundle');
      const hashed = await get('/assets/index-a_2-xYz9.js');
      assert.equal(
        hashed.headers.get('cache-control'),
        'private, max-age=31536000, immutable',
      );
      assert.equal(await hashed.text(), 'bundle');
      assert.equal(await (await get('/assets/test.js')).text(), 'ok');
      const head = await get('/assets/test.js', 'HEAD');
      assert.equal(head.status, 200);
      assert.equal(head.headers.get('cache-control'), 'no-cache');
      assert.equal(await head.text(), '');
      assert.equal((await get('/favicon.svg')).status, 404);
    },
  );

  test(
    '配置请求过大或 JSON 残缺时返回 400 且不写入',
    { concurrency: true },
    async (t) => {
      const { base } = await startWorkbench(t);
      const initial = await readConfig(base);
      for (const [body, reason] of [
        ['{', /JSON/],
        [' '.repeat(12001), /过大/],
      ]) {
        const res = await fetch(base + '/api/config', {
          method: 'PUT',
          headers: { origin: base, 'content-type': 'application/json' },
          body,
        });
        assert.equal(res.status, 400);
        assert.match((await res.json()).error, reason);
      }
      assert.deepEqual(await readConfig(base), initial);
    },
  );

  test(
    '带哈希的脚本和样式按客户端能力压缩，保留原文和 HEAD 语义',
    { concurrency: true },
    async (t) => {
      const { base, assetDir } = await startWorkbench(t);
      await mkdir(assetDir + '/assets');
      const body = '/* 学习工作台 */\n'.repeat(500);
      for (const ext of ['js', 'css']) {
        const path = '/assets/main-a_2-xYz9.' + ext;
        const get = (accept, method = 'GET') =>
          fetch(base + path, {
            method,
            headers: { 'accept-encoding': accept },
          });
        assert.equal((await get('gzip')).status, 404);
        await writeFile(assetDir + path, body);
        const encoded = await get('br, GZip; q=0.8');
        assert.equal(encoded.headers.get('content-encoding'), 'gzip');
        assert.equal(encoded.headers.get('vary'), 'Accept-Encoding');
        const length = Number(encoded.headers.get('content-length'));
        assert.ok(length > 0 && length < Buffer.byteLength(body));
        assert.equal(await encoded.text(), body);
        const head = await get('gzip', 'HEAD');
        assert.equal(head.headers.get('content-encoding'), 'gzip');
        assert.equal(Number(head.headers.get('content-length')), length);
        assert.equal(await head.text(), '');
        for (const accept of ['identity', 'gzip;q=0, *;q=1']) {
          const plain = await get(accept);
          assert.equal(plain.headers.get('content-encoding'), null);
          assert.equal(plain.headers.get('vary'), 'Accept-Encoding');
          assert.equal(await plain.text(), body);
        }
      }
    },
  );

  test(
    '访问首页时会在后台预热 index.html 引用的带哈希资源',
    { concurrency: true },
    async (t) => {
      const { base, assetDir } = await startWorkbench(t);
      await mkdir(assetDir + '/assets');
      const script = 'export const ready = true;\n'.repeat(120);
      const font = Buffer.alloc(2048, 0x41);
      await writeFile(assetDir + '/assets/app-a1b2c3d4.js', script);
      await writeFile(assetDir + '/assets/font-a1b2c3d4.woff2', font);
      await writeFile(
        assetDir + '/index.html',
        '<!doctype html><head>' +
          '<link rel="preload" href="/assets/font-a1b2c3d4.woff2" as="font">' +
          '<script type="module" src="/assets/app-a1b2c3d4.js"></script>' +
          '<script type="module" src="/assets/unhashed.js"></script>' +
          '</head>',
      );

      const html = await fetch(base + '/');
      assert.equal(html.status, 200);
      assert.match(await html.text(), /app-a1b2c3d4\.js/);

      const jsRes = await fetch(base + '/assets/app-a1b2c3d4.js', {
        headers: { 'accept-encoding': 'gzip' },
      });
      assert.equal(jsRes.headers.get('content-encoding'), 'gzip');
      assert.equal(await jsRes.text(), script);

      const fontRes = await fetch(base + '/assets/font-a1b2c3d4.woff2', {
        headers: { 'accept-encoding': 'gzip' },
      });
      assert.equal(fontRes.headers.get('content-encoding'), null);
      assert.equal(fontRes.headers.get('content-type'), 'font/woff2');
      assert.equal((await fontRes.arrayBuffer()).byteLength, font.byteLength);
    },
  );
});
