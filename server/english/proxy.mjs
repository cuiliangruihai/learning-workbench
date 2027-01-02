import { spawn } from 'node:child_process';
import { readJsonBody, sendJson } from '../http-json.mjs';
import { Readable } from 'node:stream';
import { localUrl } from '../connections.mjs';
import { mediaType } from '../media-type.mjs';

const ALLOWED_SKILLS = new Set([
  'reading',
  'listening',
  'spelling',
  'speaking',
]);
const SAFE_ID_RE = /^[\w-]{1,128}$/;
const SAFE_FILENAME_RE = /^[\w.-]{1,180}$/;
const MAX_JSON_BYTES = 4 * 1024 * 1024;
const MAX_SUBMIT_BYTES = 16 * 1024;
const MAX_AUDIO_SOURCE_BYTES = 5 * 1024 * 1024;
const MAX_TRANSCODED_CACHE = 128;
const transcodedAudioCache = new Map();
const inFlightTranscodes = new Map();

function readSegment(encoded, label, validate = (id) => SAFE_ID_RE.test(id)) {
  let value;
  try {
    value = decodeURIComponent(encoded);
  } catch {
    value = '';
  }
  if (!validate(value)) {
    throw Object.assign(new Error('无效的' + label + '。'), { status: 400 });
  }
  return value;
}

function isAudioFilename(name) {
  return (
    SAFE_FILENAME_RE.test(name) && !name.includes('..') && !name.startsWith('.')
  );
}

function mapProxyError(error) {
  if (error?.name === 'AbortError') {
    return { status: 504, message: '英语服务响应超时，请稍后重试。' };
  }
  if (error?.message === 'fetch failed') {
    return {
      status: 503,
      message: '无法连接英语服务，请先启动词汇内化服务或核对连接设置。',
    };
  }
  const status = Number.isInteger(error?.status) ? error.status : 502;
  return {
    status,
    message: error?.message || '英语服务暂时不可用，请重试。',
  };
}

async function readUpstreamJson(url, options = {}) {
  const { method = 'GET', body, timeoutMs = 20_000 } = options;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method,
      redirect: 'manual',
      signal: controller.signal,
      headers: {
        accept: 'application/json',
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      throw Object.assign(
        new Error('英语 API 发生重定向，请核对 API 根地址。'),
        {
          status: 502,
        },
      );
    }
    const chunks = [];
    let size = 0;
    if (response.body) {
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > MAX_JSON_BYTES) {
          controller.abort();
          throw Object.assign(new Error('英语服务返回内容过大。'), {
            status: 502,
          });
        }
        chunks.push(chunk);
      }
    }
    const raw = Buffer.concat(chunks).toString('utf8');
    const type = mediaType(response.headers.get('content-type'));
    let parsed = null;
    if (raw) {
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = null;
      }
    }
    if (!response.ok) {
      const detail =
        parsed?.detail ||
        parsed?.error ||
        `英语服务返回 HTTP ${response.status}。`;
      return {
        status: response.status,
        data: { error: detail },
      };
    }
    if (type !== 'application/json' || parsed === null) {
      throw Object.assign(
        new Error('此地址没有返回英语接口数据，请核对 API 根地址。'),
        { status: 502 },
      );
    }
    return { status: response.status, data: parsed };
  } finally {
    clearTimeout(timer);
  }
}

function rewriteTodayPayload(payload) {
  if (
    !payload ||
    typeof payload !== 'object' ||
    !Array.isArray(payload.tasks)
  ) {
    return payload;
  }
  const tasks = payload.tasks.map((task) => {
    if (!task || typeof task !== 'object') return task;
    const src = task.source_audio_url;
    if (typeof src === 'string') {
      const match = /^\/api\/reading\/articles\/([\w-]{1,128})\/audio$/.exec(
        src,
      );
      if (match) {
        return {
          ...task,
          source_audio_url: `/api/english/reading-audio/${encodeURIComponent(match[1])}`,
        };
      }
    }
    return task;
  });
  return { ...payload, tasks };
}

function rewritePronunciationPayload(payload) {
  if (
    !payload ||
    typeof payload !== 'object' ||
    !Array.isArray(payload.phonetics)
  ) {
    return payload;
  }
  const phonetics = payload.phonetics.map((entry) => {
    if (!entry || typeof entry !== 'object') return entry;
    const rawUrl = entry.audio_url;
    if (typeof rawUrl === 'string') {
      const match = /^\/api\/pronunciation-audio\/([\w.-]{1,180})$/.exec(
        rawUrl,
      );
      if (match) {
        return {
          ...entry,
          audio_url: `/api/english/pronunciation-audio/${encodeURIComponent(match[1])}`,
        };
      }
    }
    return entry;
  });
  return { ...payload, phonetics };
}

async function proxyAudioStream(req, res, upstreamUrl) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const headers = {};
    if (typeof req.headers.range === 'string') {
      headers.range = req.headers.range;
    }
    const upstream = await fetch(upstreamUrl, {
      method: req.method === 'HEAD' ? 'HEAD' : 'GET',
      redirect: 'manual',
      signal: controller.signal,
      headers,
    });
    if (upstream.status >= 300 && upstream.status < 400) {
      await upstream.body?.cancel();
      sendJson(res, 502, { error: '音频地址发生重定向。' });
      return;
    }
    if (!upstream.ok) {
      await upstream.body?.cancel();
      sendJson(res, upstream.status, { error: '无法读取发音音频。' });
      return;
    }
    const outHeaders = {
      'content-type':
        upstream.headers.get('content-type') || 'application/octet-stream',
      'cache-control':
        upstream.headers.get('cache-control') || 'private, max-age=3600',
    };
    for (const h of ['content-length', 'content-range', 'accept-ranges']) {
      const val = upstream.headers.get(h);
      if (val) outHeaders[h] = val;
    }
    res.writeHead(upstream.status, outHeaders);
    if (req.method === 'HEAD' || !upstream.body) {
      res.end();
      return;
    }
    await new Promise((resolveStream, rejectStream) => {
      const stream = Readable.fromWeb(upstream.body);
      stream.on('error', rejectStream);
      res.on('close', resolveStream);
      stream.on('end', resolveStream);
      stream.pipe(res);
    });
  } finally {
    clearTimeout(timer);
  }
}

function storeTranscodedAudio(key, buffer) {
  if (transcodedAudioCache.has(key)) transcodedAudioCache.delete(key);
  else if (transcodedAudioCache.size >= MAX_TRANSCODED_CACHE) {
    const oldest = transcodedAudioCache.keys().next().value;
    if (oldest !== undefined) transcodedAudioCache.delete(oldest);
  }
  transcodedAudioCache.set(key, buffer);
}

function transcodeOggBufferToMp3(inputBuffer, signal) {
  return new Promise((resolve, reject) => {
    const proc = spawn(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        'pipe:0',
        '-f',
        'mp3',
        '-codec:a',
        'libmp3lame',
        '-b:a',
        '64k',
        'pipe:1',
      ],
      { signal, stdio: ['pipe', 'pipe', 'pipe'] },
    );
    const chunks = [];
    let stderr = '';
    proc.stdout.on('data', (chunk) => chunks.push(chunk));
    proc.stderr.on('data', (chunk) => {
      if (stderr.length < 1024) stderr += chunk.toString('utf8');
    });
    proc.on('error', (err) => {
      reject(
        Object.assign(
          new Error(
            err?.code === 'ENOENT'
              ? '未找到 ffmpeg，无法转换 .ogg 发音音频。'
              : '音频转码启动失败。',
          ),
          { status: 502 },
        ),
      );
    });
    proc.on('close', (code) => {
      if (code === 0 && chunks.length > 0) {
        resolve(Buffer.concat(chunks));
        return;
      }
      reject(
        Object.assign(
          new Error(
            stderr.trim() ? `音频转码失败：${stderr.trim()}` : '音频转码失败。',
          ),
          { status: 502 },
        ),
      );
    });
    proc.stdin.on('error', () => {
      // Ignore EPIPE when ffmpeg exits early; close handler reports error.
    });
    proc.stdin.end(inputBuffer);
  });
}

async function fetchTranscodedMp3(upstreamUrl) {
  const cached = transcodedAudioCache.get(upstreamUrl);
  if (cached) {
    storeTranscodedAudio(upstreamUrl, cached);
    return { status: 200, buffer: cached };
  }
  const existing = inFlightTranscodes.get(upstreamUrl);
  if (existing) return existing;

  const work = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20_000);
    try {
      const upstream = await fetch(upstreamUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
      });
      if (upstream.status >= 300 && upstream.status < 400) {
        await upstream.body?.cancel();
        throw Object.assign(new Error('音频地址发生重定向。'), { status: 502 });
      }
      if (!upstream.ok) {
        await upstream.body?.cancel();
        return {
          status: upstream.status,
          error: '无法读取发音音频。',
        };
      }
      const chunks = [];
      let size = 0;
      if (upstream.body) {
        for await (const chunk of upstream.body) {
          size += chunk.length;
          if (size > MAX_AUDIO_SOURCE_BYTES) {
            controller.abort();
            throw Object.assign(new Error('发音音频文件过大。'), {
              status: 502,
            });
          }
          chunks.push(chunk);
        }
      }
      const mp3 = await transcodeOggBufferToMp3(
        Buffer.concat(chunks),
        controller.signal,
      );
      storeTranscodedAudio(upstreamUrl, mp3);
      return { status: 200, buffer: mp3 };
    } finally {
      clearTimeout(timer);
    }
  })().finally(() => {
    if (inFlightTranscodes.get(upstreamUrl) === work) {
      inFlightTranscodes.delete(upstreamUrl);
    }
  });

  inFlightTranscodes.set(upstreamUrl, work);
  return work;
}

function sendAudioBuffer(req, res, buffer, contentType) {
  const total = buffer.length;
  const baseHeaders = {
    'content-type': contentType,
    'accept-ranges': 'bytes',
    'cache-control': 'public, max-age=31536000, immutable',
  };
  const rangeHeader = req.headers.range;
  if (typeof rangeHeader === 'string') {
    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
    if (match && (match[1] !== '' || match[2] !== '')) {
      const start = match[1] ? Number.parseInt(match[1], 10) : 0;
      const end = match[2] ? Number.parseInt(match[2], 10) : total - 1;
      if (
        Number.isNaN(start) ||
        Number.isNaN(end) ||
        start < 0 ||
        start >= total ||
        end < start
      ) {
        res.writeHead(416, { 'content-range': `bytes */${total}` });
        res.end();
        return;
      }
      const clampedEnd = Math.min(end, total - 1);
      const slice = buffer.subarray(start, clampedEnd + 1);
      res.writeHead(206, {
        ...baseHeaders,
        'content-range': `bytes ${start}-${clampedEnd}/${total}`,
        'content-length': String(slice.length),
      });
      res.end(req.method === 'HEAD' ? undefined : slice);
      return;
    }
  }
  res.writeHead(200, {
    ...baseHeaders,
    'content-length': String(total),
  });
  res.end(req.method === 'HEAD' ? undefined : buffer);
}

export function createEnglishProxy({ getApiUrl }) {
  function resolveBaseUrl() {
    const raw = typeof getApiUrl === 'function' ? getApiUrl() : '';
    if (!raw) {
      throw Object.assign(new Error('请先在连接设置中填写英语 API 根地址。'), {
        status: 400,
      });
    }
    try {
      localUrl(raw, { api: true });
    } catch (error) {
      throw Object.assign(new Error(error.message), { status: 400 });
    }
    return raw;
  }

  async function handle(req, res, parsedUrl) {
    const pathname = parsedUrl.pathname;
    if (!pathname.startsWith('/api/english/')) return false;
    if (pathname === '/api/english/handwriting-ocr') return false;

    const method = req.method || 'GET';

    try {
      if (pathname === '/api/english/today' && method === 'GET') {
        const base = resolveBaseUrl();
        const upstream = new URL('api/practice/today', base);
        const includeTasks = parsedUrl.searchParams.get('include_tasks');
        if (includeTasks === 'false' || includeTasks === 'true') {
          upstream.searchParams.set('include_tasks', includeTasks);
        }
        const skill = parsedUrl.searchParams.get('skill');
        if (skill) {
          if (!ALLOWED_SKILLS.has(skill)) {
            sendJson(res, 400, { error: '不支持的英语技能参数。' });
            return true;
          }
          upstream.searchParams.set('skill', skill);
        }
        const result = await readUpstreamJson(upstream.href, {
          timeoutMs: 25_000,
        });
        sendJson(res, result.status, rewriteTodayPayload(result.data));
        return true;
      }

      const submitMatch = /^\/api\/english\/tasks\/([^/]+)\/submit$/.exec(
        pathname,
      );
      if (submitMatch && method === 'POST') {
        const origin = req.headers.origin;
        const reqHost = req.headers.host;
        if (
          (origin !== `http://${reqHost}` && origin !== 'tauri://localhost') ||
          mediaType(req.headers['content-type']) !== 'application/json'
        ) {
          sendJson(res, 403, { error: '请从工作台页面提交英语练习。' });
          return true;
        }
        const taskId = readSegment(submitMatch[1], '任务编号');
        const payload = await readJsonBody(req, {
          maxBytes: MAX_SUBMIT_BYTES,
          empty: 'allow-blank',
        });
        const base = resolveBaseUrl();
        const upstream = new URL(
          `api/practice/${encodeURIComponent(taskId)}/submit`,
          base,
        );
        const result = await readUpstreamJson(upstream.href, {
          method: 'POST',
          body: payload,
          timeoutMs: 20_000,
        });
        sendJson(res, result.status, result.data);
        return true;
      }

      const itemMatch = /^\/api\/english\/items\/([^/]+)$/.exec(pathname);
      if (itemMatch && method === 'GET') {
        const itemId = readSegment(itemMatch[1], '词条编号');
        const base = resolveBaseUrl();
        const upstream = new URL(
          `api/items/${encodeURIComponent(itemId)}`,
          base,
        );
        const result = await readUpstreamJson(upstream.href, {
          timeoutMs: 15_000,
        });
        sendJson(res, result.status, result.data);
        return true;
      }

      if (
        (pathname === '/api/english/pronunciation' ||
          pathname === '/api/english/pronunciation/saved') &&
        method === 'GET'
      ) {
        const text = (parsedUrl.searchParams.get('text') || '').trim();
        if (!text || text.length > 160) {
          sendJson(res, 400, { error: '请提供有效的查询词条。' });
          return true;
        }
        const base = resolveBaseUrl();
        const targetPath =
          pathname === '/api/english/pronunciation/saved'
            ? 'api/pronunciation/saved'
            : 'api/pronunciation';
        const upstream = new URL(targetPath, base);
        upstream.searchParams.set('text', text);
        const result = await readUpstreamJson(upstream.href, {
          timeoutMs: 22_000,
        });
        sendJson(res, result.status, rewritePronunciationPayload(result.data));
        return true;
      }

      const audioMatch = /^\/api\/english\/pronunciation-audio\/([^/]+)$/.exec(
        pathname,
      );
      if (audioMatch && (method === 'GET' || method === 'HEAD')) {
        const filename = readSegment(
          audioMatch[1],
          '音频文件名',
          isAudioFilename,
        );
        const base = resolveBaseUrl();
        const upstream = new URL(
          `api/pronunciation-audio/${encodeURIComponent(filename)}`,
          base,
        );
        const wantsMp3 =
          parsedUrl.searchParams.get('format') === 'mp3' &&
          filename.toLowerCase().endsWith('.ogg');
        if (wantsMp3) {
          const result = await fetchTranscodedMp3(upstream.href);
          if (result.error) {
            sendJson(res, result.status, { error: result.error });
            return true;
          }
          sendAudioBuffer(req, res, result.buffer, 'audio/mpeg');
          return true;
        }
        await proxyAudioStream(req, res, upstream.href);
        return true;
      }

      const readingAudioMatch = /^\/api\/english\/reading-audio\/([^/]+)$/.exec(
        pathname,
      );
      if (readingAudioMatch && (method === 'GET' || method === 'HEAD')) {
        const articleId = readSegment(readingAudioMatch[1], '音频编号');
        const base = resolveBaseUrl();
        const upstream = new URL(
          `api/reading/articles/${encodeURIComponent(articleId)}/audio`,
          base,
        );
        await proxyAudioStream(req, res, upstream.href);
        return true;
      }

      return false;
    } catch (error) {
      if (!res.headersSent) {
        const mapped = mapProxyError(error);
        sendJson(res, mapped.status, { error: mapped.message });
      } else {
        res.end();
      }
      return true;
    }
  }

  return { handle };
}
