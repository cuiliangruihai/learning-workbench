import { acceptsGzip, readJsonBody, sendJson } from './http-json.mjs';
import { mediaType } from './media-type.mjs';
import { createServer } from 'node:http';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, extname } from 'node:path';
import { createLanAuth } from './auth.mjs';
import { connectionStore, PROJECT_IDS } from './connections.mjs';
import { projectState } from './projects.mjs';
import {
  createPracticeService,
  getLanAddresses,
  getLanUrls,
} from './practice/handler.mjs';
import { closeServerStreams } from './practice/event-stream.mjs';
import { createEnglishProxy } from './english/proxy.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const types = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.woff2', 'font/woff2'],
  ['.woff', 'font/woff'],
  ['.ttf', 'font/ttf'],
  ['.svg', 'image/svg+xml'],
]);

function assetFile(path) {
  if (path === '/') return 'index.html';
  if (path === '/editor.html') return 'editor.html';
  if (path === '/favicon.svg') return 'favicon.svg';
  if (/^\/assets\/[\w.-]+$/.test(path) && types.has(extname(path)))
    return path.slice(1);
}

const compress = promisify(gzip);

async function readAsset(path, gzipEnabled) {
  const body = await readFile(path);
  if (!gzipEnabled || body.length < 1024) return { body };
  return { body: await compress(body, { level: 3 }), encoding: 'gzip' };
}

export async function createHandler({
  assetDir = resolve(root, 'web/dist'),
  configFile = process.env.WORKBENCH_CONFIG_FILE ||
    resolve(root, 'work/connections.json'),
  allowLan = false,
  host = allowLan ? '0.0.0.0' : '127.0.0.1',
  lanToken = process.env.WORKBENCH_LAN_TOKEN,
  lanAuthEnabled = process.env.WORKBENCH_LAN_AUTH === '1',
  vaultDir,
  practiceStatePath,
  mockStatePath,
  dbPath,
  watchVault = true,
  enableOtd = false,
  otd,
  handwritingOcr,
} = {}) {
  const store = await connectionStore(configFile);
  const lanAuth = createLanAuth({ allowLan, lanToken, lanAuthEnabled });
  let ocrInstance = handwritingOcr || null;
  let ocrPromise = null;
  function getOcr() {
    if (ocrInstance) return Promise.resolve(ocrInstance);
    ocrPromise ??= import('./english/handwriting-ocr.mjs').then(
      ({ createHandwritingOcr }) => {
        ocrInstance = createHandwritingOcr();
        return ocrInstance;
      },
    );
    return ocrPromise;
  }
  const getEnglishApiUrl = () => store.read().projects.english.apiUrl;
  const englishProxy = createEnglishProxy({
    getApiUrl: getEnglishApiUrl,
  });
  const practice = createPracticeService({
    host,
    vaultDir,
    statePath: practiceStatePath,
    mockStatePath,
    dbPath,
    watchVault,
    enableOtd,
    otd,
    getEnglishApiUrl,
    getOcr,
  });

  // Share in-flight reads/compression and their results only for content-hashed Vite bundles.
  const bundles = new Map();
  function loadAsset(file, useGzip, cacheable) {
    const cacheKey = useGzip ? `${file}:gzip` : file;
    if (cacheable && bundles.has(cacheKey)) return bundles.get(cacheKey);
    const asset = readAsset(resolve(assetDir, file), useGzip).catch((error) => {
      if (bundles.get(cacheKey) === asset) bundles.delete(cacheKey);
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (cacheable) {
      if (bundles.size >= 128) bundles.delete(bundles.keys().next().value);
      bundles.set(cacheKey, asset);
    }
    return asset;
  }

  function warmIndexAssets(html) {
    for (const [, file] of html.matchAll(
      /(?:src|href)=["']\/?(assets\/[^"'?#]+)["']/g,
    )) {
      if (
        !/^assets\/.+-[\w-]{8}\.[\w]+$/.test(file) ||
        !types.has(extname(file))
      ) {
        continue;
      }
      void loadAsset(file, /\.(js|css)$/.test(file), true).catch(() => {});
    }
  }

  // Pre-read and pre-gzip startup bundles in the background while the server binds.
  void readFile(resolve(assetDir, 'index.html'), 'utf8')
    .then(warmIndexAssets)
    .catch(() => {});

  function isAllowedHost(reqHost, port) {
    if ([`127.0.0.1:${port}`, `localhost:${port}`].includes(reqHost))
      return true;
    if (!allowLan) return false;
    return getLanAddresses().some((ip) => `${ip}:${port}` === reqHost);
  }

  const handler = async (request, response) => {
    const reqHost = request.headers.host;
    const port = request.socket.localPort;
    if (!isAllowedHost(reqHost, port)) {
      sendJson(response, 403, {
        error: allowLan ? 'Host 地址不在允许范围。' : '工作台仅接受本机访问。',
      });
      return;
    }
    response.setHeader('x-content-type-options', 'nosniff');
    response.setHeader('referrer-policy', 'no-referrer');
    response.setHeader(
      'content-security-policy',
      "default-src 'self'; script-src 'self'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' blob: https://us.i.posthog.com https://eu.i.posthog.com; frame-src 'self' http://127.0.0.1:* https://127.0.0.1:* http://localhost:* https://localhost:*; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    );
    let parsedUrl;
    try {
      parsedUrl = new URL(request.url, `http://${reqHost}`);
    } catch {
      sendJson(response, 400, { error: '网址无效。' });
      return;
    }
    const path = parsedUrl.pathname;
    try {
      const origin = request.headers.origin;
      if (
        origin === 'tauri://localhost' &&
        ((request.method === 'GET' && path.startsWith('/api/projects/')) ||
          path.startsWith('/api/practice/') ||
          path.startsWith('/api/english/') ||
          path.startsWith('/api/auth/') ||
          path.startsWith('/vault-assets/'))
      ) {
        response.setHeader('access-control-allow-origin', 'tauri://localhost');
        if (
          path.startsWith('/api/practice/books/') ||
          path.startsWith('/vault-assets/')
        ) {
          response.setHeader(
            'access-control-expose-headers',
            'Accept-Ranges, Content-Range, Content-Length, ETag',
          );
        }
      }
      if (
        request.method === 'OPTIONS' &&
        (path.startsWith('/api/practice/') ||
          path.startsWith('/api/english/') ||
          path.startsWith('/api/auth/') ||
          path.startsWith('/vault-assets/'))
      ) {
        if (origin === 'tauri://localhost' || origin === `http://${reqHost}`) {
          response.setHeader(
            'access-control-allow-methods',
            'GET, POST, PUT, PATCH, DELETE, OPTIONS',
          );
          response.setHeader(
            'access-control-allow-headers',
            'Content-Type, Range, If-None-Match, Authorization',
          );
        }
        response.writeHead(204);
        response.end();
        return;
      }
      if (await lanAuth.handleAuthRoute(request, response, path)) {
        return;
      }
      if (!lanAuth.enforce(request, response, path)) {
        return;
      }
      if (path === '/api/health' && request.method === 'GET') {
        sendJson(response, 200, { ok: true, app: 'learning-workbench' });
      } else if (path === '/api/config' && request.method === 'GET') {
        sendJson(response, 200, store.read());
      } else if (path === '/api/config' && request.method === 'PUT') {
        if (
          request.headers.origin !== `http://${reqHost}` ||
          mediaType(request.headers['content-type']) !== 'application/json'
        ) {
          sendJson(response, 403, { error: '请从工作台页面保存连接设置。' });
          return;
        }
        let input;
        try {
          input = await readJsonBody(request, {
            maxBytes: 12_000,
            label: '连接配置',
          });
        } catch (error) {
          sendJson(response, 400, { error: error.message });
          return;
        }
        try {
          sendJson(response, 200, await store.save(input));
        } catch (error) {
          const invalid = error.code === undefined;
          sendJson(response, invalid ? 400 : 500, {
            error: invalid
              ? error.message
              : '无法保存连接设置，请检查工作目录权限。',
          });
        }
      } else if (
        path.startsWith('/api/projects/') &&
        request.method === 'GET'
      ) {
        const id = path.slice('/api/projects/'.length);
        if (!PROJECT_IDS.includes(id)) {
          sendJson(response, 404, { error: '项目不存在。' });
          return;
        }
        const config = store.read();
        sendJson(response, 200, await projectState(id, config.projects[id]));
      } else if (
        path === '/api/english/handwriting-ocr' &&
        request.method === 'POST'
      ) {
        if (
          (origin !== `http://${reqHost}` && origin !== 'tauri://localhost') ||
          mediaType(request.headers['content-type']) !== 'application/json'
        ) {
          sendJson(response, 403, { error: '请从工作台页面调用手写识别。' });
          return;
        }
        let input;
        try {
          input = await readJsonBody(request, {
            maxBytes: 2_000_000,
            label: '手写图片',
          });
        } catch (error) {
          sendJson(response, 400, { error: error.message });
          return;
        }
        try {
          const ocr = await getOcr();
          const ocrOpts = {};
          if (typeof input?.mode === 'string') ocrOpts.mode = input.mode;
          if (Array.isArray(input?.languages))
            ocrOpts.languages = input.languages;
          if (typeof input?.usesLanguageCorrection === 'boolean') {
            ocrOpts.usesLanguageCorrection = input.usesLanguageCorrection;
          }
          const result =
            Object.keys(ocrOpts).length > 0
              ? await ocr.recognizePngBase64(input?.pngBase64, ocrOpts)
              : await ocr.recognizePngBase64(input?.pngBase64);
          sendJson(response, 200, result);
        } catch (error) {
          const status = Number.isInteger(error?.status) ? error.status : 500;
          sendJson(response, status, {
            error: error?.message || '本机手写识别失败，请重试。',
          });
        }
      } else if (await englishProxy.handle(request, response, parsedUrl)) {
        return;
      } else if (await practice.handle(request, response, parsedUrl)) {
        return;
      } else if (assetFile(path) && ['GET', 'HEAD'].includes(request.method)) {
        const file = assetFile(path);
        const immutable = /^assets\/.+-[\w-]{8}\.[\w]+$/.test(file);
        const compressible = immutable && /\.(js|css)$/.test(file);
        const useGzip =
          compressible && acceptsGzip(request.headers['accept-encoding']);
        const result = await loadAsset(file, useGzip, immutable);
        if (!result) return sendJson(response, 404, { error: '页面不存在。' });
        const { body, encoding } = result;
        response.writeHead(200, {
          'content-type': types.get(extname(file)),
          'content-length': body.length,
          ...(compressible && { vary: 'Accept-Encoding' }),
          ...(encoding && { 'content-encoding': encoding }),
          'cache-control': immutable
            ? 'private, max-age=31536000, immutable'
            : 'no-cache',
        });
        response.end(request.method === 'HEAD' ? undefined : body);
        if (file === 'index.html' && request.method === 'GET') {
          warmIndexAssets(body.toString('utf8'));
        }
      } else {
        sendJson(response, 404, { error: '页面不存在。' });
      }
    } catch {
      if (!response.headersSent)
        sendJson(response, 500, {
          error: '本地服务暂时无法处理请求，请重试。',
        });
      else response.end();
    }
  };
  handler.lanAuth = lanAuth;
  handler.close = () => {
    practice.close();
    ocrInstance?.close?.();
  };
  return handler;
}

export async function createWorkbench(options) {
  const handler = await createHandler(options);
  const server = createServer(handler);
  server.requestTimeout = 25_000;
  server.headersTimeout = 10_000;
  server.once('close', () => handler.close?.());
  return server;
}

export async function startServer() {
  const port = Number(process.env.WORKBENCH_PORT || 5188);
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    throw new Error('WORKBENCH_PORT 须为 1024–65535 的整数。');
  const host = process.env.WORKBENCH_HOST || '127.0.0.1';
  if (!['127.0.0.1', '0.0.0.0'].includes(host))
    throw new Error('WORKBENCH_HOST 须为 127.0.0.1 或 0.0.0.0。');
  const server = await createWorkbench({
    allowLan: host === '0.0.0.0',
    host,
    enableOtd: process.env.WORKBENCH_OTD_DISABLED !== '1',
  });
  server.on('error', (error) => {
    console.error(
      error.code === 'EADDRINUSE'
        ? `端口 ${port} 已占用。请设置 WORKBENCH_PORT 后重试。`
        : error.message,
    );
    process.exitCode = 1;
  });
  server.listen(port, host, () => {
    console.log(`学习工作台：http://${host}:${port}`);
    if (host === '0.0.0.0') {
      for (const lan of getLanUrls(port)) {
        console.log(`局域网 / iPad 访问：${lan}`);
      }
    }
  });
  for (const signal of ['SIGINT', 'SIGTERM'])
    process.on(signal, () => {
      closeServerStreams(server);
      server.close();
      server.closeIdleConnections?.();
      server.closeAllConnections?.();
    });
  return server;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await startServer();
}
