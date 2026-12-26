import { mediaType } from './media-type.mjs';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, extname } from 'node:path';
import { connectionStore, PROJECT_IDS } from './connections.mjs';
import { projectState } from './projects.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const types = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.woff2', 'font/woff2'],
  ['.woff', 'font/woff'],
  ['.ttf', 'font/ttf'],
  ['.svg', 'image/svg+xml'],
]);

function assetFile(path) {
  if (path === '/') return 'index.html';
  if (path === '/favicon.svg') return 'favicon.svg';
  if (/^\/assets\/[\w.-]+$/.test(path) && types.has(extname(path)))
    return path.slice(1);
}

function json(response, status, data) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  response.end(JSON.stringify(data));
}

async function requestBody(request) {
  let body = '';
  for await (const chunk of request) {
    body += chunk;
    if (Buffer.byteLength(body) > 12_000) throw new Error('连接配置过大。');
  }
  try {
    return JSON.parse(body);
  } catch {
    throw new Error('连接配置须为 JSON。');
  }
}

export async function createHandler({
  assetDir = resolve(root, 'web/dist'),
  configFile = process.env.WORKBENCH_CONFIG_FILE ||
    resolve(root, 'work/connections.json'),
} = {}) {
  const store = await connectionStore(configFile);
  return async (request, response) => {
    const host = request.headers.host;
    const port = request.socket.localPort;
    if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(host)) {
      json(response, 403, { error: '工作台仅接受本机访问。' });
      return;
    }
    response.setHeader('x-content-type-options', 'nosniff');
    response.setHeader('referrer-policy', 'no-referrer');
    response.setHeader(
      'content-security-policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' blob: https://us.i.posthog.com https://eu.i.posthog.com; frame-src http://127.0.0.1:* https://127.0.0.1:* http://localhost:* https://localhost:*; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    );
    let path;
    try {
      path = new URL(request.url, `http://${host}`).pathname;
    } catch {
      json(response, 400, { error: '网址无效。' });
      return;
    }
    try {
      if (
        request.method === 'GET' &&
        request.headers.origin === 'tauri://localhost' &&
        path.startsWith('/api/projects/')
      ) {
        response.setHeader('access-control-allow-origin', 'tauri://localhost');
      }
      if (path === '/api/health' && request.method === 'GET') {
        json(response, 200, { ok: true, app: 'learning-workbench' });
      } else if (path === '/api/config' && request.method === 'GET') {
        json(response, 200, store.read());
      } else if (path === '/api/config' && request.method === 'PUT') {
        if (
          request.headers.origin !== `http://${host}` ||
          mediaType(request.headers['content-type']) !== 'application/json'
        ) {
          json(response, 403, { error: '请从工作台页面保存连接设置。' });
          return;
        }
        let input;
        try {
          input = await requestBody(request);
        } catch (error) {
          json(response, 400, { error: error.message });
          return;
        }
        try {
          json(response, 200, await store.save(input));
        } catch (error) {
          const invalid = error.code === undefined;
          json(response, invalid ? 400 : 500, {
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
          json(response, 404, { error: '项目不存在。' });
          return;
        }
        const config = store.read();
        json(response, 200, await projectState(id, config.projects[id]));
      } else if (assetFile(path) && ['GET', 'HEAD'].includes(request.method)) {
        const file = assetFile(path);
        const body = await readFile(resolve(assetDir, file)).catch((error) => {
          if (error.code !== 'ENOENT') throw error;
          return null;
        });
        if (!body) return json(response, 404, { error: '页面不存在。' });
        response.writeHead(200, {
          'content-type': types.get(extname(file)),
          // Vite changes the eight-character hash when the asset changes.
          'cache-control': /^assets\/.+-[\w-]{8}\.[\w]+$/.test(file)
            ? 'private, max-age=31536000, immutable'
            : 'no-cache',
        });
        response.end(request.method === 'HEAD' ? undefined : body);
      } else {
        json(response, 404, { error: '页面不存在。' });
      }
    } catch {
      if (!response.headersSent)
        json(response, 500, { error: '本地服务暂时无法处理请求，请重试。' });
      else response.end();
    }
  };
}

export async function createWorkbench(options) {
  const server = createServer(await createHandler(options));
  server.requestTimeout = 25_000;
  server.headersTimeout = 10_000;
  return server;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const port = Number(process.env.WORKBENCH_PORT || 5188);
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    throw new Error('WORKBENCH_PORT 须为 1024–65535 的整数。');
  const server = await createWorkbench();
  server.on('error', (error) => {
    console.error(
      error.code === 'EADDRINUSE'
        ? `端口 ${port} 已占用。请设置 WORKBENCH_PORT 后重试。`
        : error.message,
    );
    process.exitCode = 1;
  });
  server.listen(port, '127.0.0.1', () =>
    console.log(`学习工作台：http://127.0.0.1:${port}`),
  );
  for (const signal of ['SIGINT', 'SIGTERM'])
    process.on(signal, () => {
      server.close();
      server.closeIdleConnections?.();
    });
}
