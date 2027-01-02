import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { describe, test } from 'node:test';
import {
  listen,
  readConfig,
  saveConfig,
  startWorkbench,
} from './testing/http.mjs';

async function startProxy(t, handler) {
  const upstream = createServer(handler);
  t.after(() => upstream[Symbol.asyncDispose]());
  const { base } = await startWorkbench(t);
  const cfg = await readConfig(base);
  cfg.projects.english.apiUrl = await listen(upstream);
  assert.equal((await saveConfig(base, cfg)).status, 200);
  return (path, options = {}) =>
    fetch(base + '/api/english/' + path, {
      ...options,
      headers: { origin: base, ...options.headers },
    });
}

// 0.15s 24kHz mono silent Ogg Opus fixture (avoids spawning ffmpeg just to synthesize test input).
const SAMPLE_OGG_BYTES = Buffer.from(
  'T2dnUwACAAAAAAAAAAA5Vz+HAAAAAFd8KyUBE09wdXNIZWFkAQE4AcBdAAAAAABPZ2dTAAAAAAAAAAAAADlXP4cBAAAA1STBJQE+T3B1c1RhZ3MNAAAATGF2ZjYyLjEyLjEwMQEAAAAdAAAAZW5jb2Rlcj1MYXZjNjIuMjguMTAxIGxpYm9wdXNPZ2dTAARYHQAAAAAAADlXP4cCAAAAOlQAjggDAwMDAwMDA9j//tj//tj//tj//tj//tj//tj//tj//g==',
  'base64',
);

describe('english proxy endpoints', { concurrency: true }, () => {
  test('英语代理转发今日任务、提交判题、发音查询并重写本地音频路径', async (t) => {
    const received = [];
    const request = await startProxy(t, async (req, res) => {
      const parsed = new URL(req.url, 'http://127.0.0.1');
      if (parsed.pathname === '/api/practice/today') {
        received.push({ path: parsed.pathname, query: parsed.search });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            review_count: 2,
            weak_skill: 'speaking',
            skill_counts: {
              reading: 1,
              listening: 0,
              spelling: 1,
              speaking: 0,
            },
            tasks: [
              {
                id: 'task-1',
                item_id: 'item-1',
                skill: 'listening',
                task_type: 'listening_choice',
                prompt: 'approach',
                correct_answer: '方法',
                source_audio_url: '/api/reading/articles/art-42/audio',
              },
            ],
          }),
        );
        return;
      }
      if (
        parsed.pathname === '/api/practice/task-1/submit' &&
        req.method === 'POST'
      ) {
        let body = '';
        for await (const c of req) body += c;
        received.push({ path: parsed.pathname, body: JSON.parse(body) });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            is_correct: true,
            feedback: '回答正确',
            correct_answer: 'approach',
            score_change: 10,
            skill: 'spelling',
            new_skill_score: 64,
            retry_required: false,
          }),
        );
        return;
      }
      if (parsed.pathname === '/api/pronunciation') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            provider: 'cache',
            word: 'approach',
            phonetics: [
              {
                audio_url: '/api/pronunciation-audio/approach_1.mp3',
                phonetic: '/əˈproʊtʃ/',
                accent: 'US',
                source_url: null,
              },
            ],
          }),
        );
        return;
      }
      if (parsed.pathname === '/api/pronunciation-audio/approach_1.mp3') {
        res.writeHead(200, {
          'content-type': 'audio/mpeg',
          'accept-ranges': 'bytes',
        });
        res.end(Buffer.from('ID3FAKEAUDIO'));
        return;
      }
      res.writeHead(404).end();
    });
    // 1. Today tasks proxy + audio URL rewrite
    const todayRes = await request('today?skill=spelling');
    assert.equal(todayRes.status, 200);
    const todayData = await todayRes.json();
    assert.equal(todayData.review_count, 2);
    assert.equal(
      todayData.tasks[0].source_audio_url,
      '/api/english/reading-audio/art-42',
    );
    assert.equal(received[0].query, '?skill=spelling');

    // 2. Rejects unknown skill query
    const badSkill = await request('today?skill=course');
    assert.equal(badSkill.status, 400);

    // 3. Submit enforces CSRF origin check
    const badOrigin = await request('tasks/task-1/submit', {
      method: 'POST',
      headers: {
        origin: 'http://localhost:9999',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ user_answer: 'approach' }),
    });
    assert.equal(badOrigin.status, 403);

    const okSubmit = await request('tasks/task-1/submit', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
      },
      body: JSON.stringify({ user_answer: 'approach' }),
    });
    assert.equal(okSubmit.status, 200);
    assert.equal((await okSubmit.json()).new_skill_score, 64);

    // 4. Pronunciation rewrites audio path & streams audio bytes
    const pronRes = await request('pronunciation?text=approach');
    assert.equal(pronRes.status, 200);
    const pron = await pronRes.json();
    assert.equal(
      pron.phonetics[0].audio_url,
      '/api/english/pronunciation-audio/approach_1.mp3',
    );

    const audioRes = await request('pronunciation-audio/approach_1.mp3');
    assert.equal(audioRes.status, 200);
    assert.equal(audioRes.headers.get('content-type'), 'audio/mpeg');
    assert.equal(await audioRes.text(), 'ID3FAKEAUDIO');

    // 5. Rejects path traversal in audio filename
    const badFile = await request('pronunciation-audio/..%2Fsecret.mp3');
    assert.equal(badFile.status, 400);
  });

  test('英语 API 未配置时返回 400 提示', { concurrency: true }, async (t) => {
    const { base } = await startWorkbench(t);
    const cfg = await readConfig(base);
    cfg.projects.english.apiUrl = '';
    assert.equal((await saveConfig(base, cfg)).status, 200);

    const res = await fetch(base + '/api/english/today?include_tasks=false');
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /API/);
  });

  test(
    '英语代理校验路径和提交大小，空白答案按空对象转发',
    { concurrency: true },
    async (t) => {
      const received = [];
      const request = await startProxy(t, async (req, res) => {
        let body = '';
        for await (const chunk of req) body += chunk;
        received.push([req.method, req.url, body]);
        res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
      });
      const submit = (id, body) =>
        request('tasks/' + id + '/submit', {
          method: 'POST',
          headers: {
            origin: 'tauri://localhost',
            'content-type': 'application/json',
          },
          body,
        });
      assert.equal((await submit('task1', '文'.repeat(5500))).status, 413);
      assert.equal((await submit('%', '{}')).status, 400);
      for (const path of [
        'items/a%2Fb',
        'reading-audio/bad.id',
        'pronunciation-audio/.hidden',
        'pronunciation-audio/a..b',
        'pronunciation?text=',
      ]) {
        assert.equal((await request(path)).status, 400, path);
      }
      assert.equal((await submit('task1', '  ')).status, 200);
      assert.equal((await request('items/word_1')).status, 200);
      assert.equal(
        (await request('pronunciation/saved?text=word')).status,
        200,
      );
      assert.equal((await request('today?include_tasks=false')).status, 200);
      assert.deepEqual(received, [
        ['POST', '/api/practice/task1/submit', '{}'],
        ['GET', '/api/items/word_1', ''],
        ['GET', '/api/pronunciation/saved?text=word', ''],
        ['GET', '/api/practice/today?include_tasks=false', ''],
      ]);
    },
  );

  test(
    '英语代理保留上游错误，拒绝重定向、无效 JSON 和超大响应',
    { concurrency: true },
    async (t) => {
      const request = await startProxy(t, (req, res) => {
        switch (req.url) {
          case '/api/items/redirect':
          case '/api/reading/articles/redirect/audio':
            return res.writeHead(302, { location: '/other' }).end();
          case '/api/items/invalid':
            return res.writeHead(200).end('<html>');
          case '/api/items/large':
            return res.writeHead(200).end(Buffer.alloc(4 * 1024 * 1024 + 1));
          default:
            return res
              .writeHead(404)
              .end(JSON.stringify({ detail: '词条未找到' }));
        }
      });
      for (const [path, status, message] of [
        ['items/missing', 404, /词条未找到/],
        ['items/redirect', 502, /重定向/],
        ['items/invalid', 502, /没有返回/],
        ['items/large', 502, /过大/],
        ['reading-audio/redirect', 502, /重定向/],
        ['reading-audio/missing', 404, /音频/],
      ]) {
        const response = await request(path);
        assert.equal(response.status, status, path);
        assert.match((await response.json()).error, message);
      }
    },
  );

  test(
    '阅读音频 HEAD 转发范围并保留分段响应头',
    { concurrency: true },
    async (t) => {
      const request = await startProxy(t, (req, res) => {
        res.writeHead(206, {
          'content-range':
            req.headers.range === 'bytes=1-2' ? 'bytes 1-2/5' : 'bytes 0-4/5',
          'content-length': '2',
        });
        res.end();
      });
      const response = await request('reading-audio/art-1', {
        method: 'HEAD',
        headers: { range: 'bytes=1-2' },
      });
      assert.equal(response.status, 206);
      assert.equal(response.headers.get('content-range'), 'bytes 1-2/5');
      assert.equal(await response.text(), '');
    },
  );

  test(
    '英语代理支持将 .ogg 发音音频转码为 mp3 并处理分段请求',
    { concurrency: true },
    async (t) => {
      const request = await startProxy(t, (req, res) => {
        if (req.url === '/api/pronunciation-audio/sample.ogg') {
          res.writeHead(200, { 'content-type': 'audio/ogg' });
          res.end(SAMPLE_OGG_BYTES);
          return;
        }
        res.writeHead(404).end();
      });

      const mp3Res = await request('pronunciation-audio/sample.ogg?format=mp3');
      assert.equal(mp3Res.status, 200);
      assert.equal(mp3Res.headers.get('content-type'), 'audio/mpeg');
      assert.equal(mp3Res.headers.get('accept-ranges'), 'bytes');
      const mp3Buf = Buffer.from(await mp3Res.arrayBuffer());
      assert.ok(mp3Buf.length > 0);
      assert.equal(Number(mp3Res.headers.get('content-length')), mp3Buf.length);

      const rangeRes = await request(
        'pronunciation-audio/sample.ogg?format=mp3',
        {
          headers: { range: 'bytes=0-15' },
        },
      );
      assert.equal(rangeRes.status, 206);
      assert.equal(
        rangeRes.headers.get('content-range'),
        `bytes 0-15/${mp3Buf.length}`,
      );
      assert.equal((await rangeRes.arrayBuffer()).byteLength, 16);

      const headRes = await request(
        'pronunciation-audio/sample.ogg?format=mp3',
        {
          method: 'HEAD',
        },
      );
      assert.equal(headRes.status, 200);
      assert.equal(
        Number(headRes.headers.get('content-length')),
        mp3Buf.length,
      );
      assert.equal((await headRes.arrayBuffer()).byteLength, 0);
    },
  );
});
