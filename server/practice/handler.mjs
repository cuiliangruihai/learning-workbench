import { readJsonBody, sendJson } from '../http-json.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPracticeLibrary } from './library.mjs';
import { readKnowledgeDoc, serveVaultAsset } from './vault-files.mjs';

let agentToolsPromise;
function loadAgentTools() {
  agentToolsPromise ??= import('./agent-tools.mjs');
  return agentToolsPromise;
}

const OTD_BASELINE_FILE = path.resolve(
  fileURLToPath(new URL('../../', import.meta.url)),
  'work/otd-baseline.json',
);

export const DEFAULT_VAULT_DIR =
  '/Users/reha/Library/CloudStorage/GoogleDrive-c997726019@gmail.com/我的云端硬盘/my_world';

const LAN_CACHE_TTL_MS = 5_000;
let cachedLanAddresses = null;
let cachedLanExpiresAt = 0;

export function getLanAddresses() {
  const now = Date.now();
  if (cachedLanAddresses && now < cachedLanExpiresAt) {
    return cachedLanAddresses;
  }
  const addresses = [];
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const addr of entries || []) {
      if (addr.family === 'IPv4' && !addr.internal) {
        addresses.push(addr.address);
      }
    }
  }
  cachedLanAddresses = addresses;
  cachedLanExpiresAt = now + LAN_CACHE_TTL_MS;
  return addresses;
}

export function getLanUrls(port) {
  return getLanAddresses().map((ip) => `http://${ip}:${port}`);
}

function isLoopbackAddress(addr) {
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function requireQuestion(body) {
  if (!body?.questionId) fail(400, 'Missing questionId');
  return body;
}

function lockAreaInput(body) {
  const {
    left,
    top,
    width,
    height,
    clientId,
    tabletRotation,
    lockAspectRatio,
  } = body || {};
  if (![left, top, width, height].every(Number.isFinite)) {
    fail(400, '演草纸坐标无效。');
  }
  return {
    left,
    top,
    width,
    height,
    clientId: typeof clientId === 'string' ? clientId : undefined,
    tabletRotation: [0, 90, 270].includes(tabletRotation)
      ? tabletRotation
      : undefined,
    lockAspectRatio:
      typeof lockAspectRatio === 'boolean' ? lockAspectRatio : undefined,
  };
}

async function tabletRequest(otd, route, params, body) {
  const clientId =
    typeof body?.clientId === 'string' ? body.clientId : undefined;
  if (route === 'GET /otd/status')
    return otd.getStatus({ refresh: params.get('refresh') === '1' });
  if (route === 'POST /otd/heartbeat') return otd.heartbeat({ clientId });
  try {
    switch (route) {
      case 'POST /otd/lock':
        return await otd.lockArea(lockAreaInput(body));
      case 'POST /otd/restore':
        return await otd.restore({ clientId, force: Boolean(body?.force) });
      case 'POST /otd/restart':
        return await otd.restartDaemon();
      default:
        fail(404, '接口不存在。');
    }
  } catch (error) {
    error.status ||= 500;
    throw error;
  }
}

function inkRequest(ink, route, params, body) {
  try {
    switch (route) {
      case 'GET /ink/draft': {
        const questionId = params.get('questionId');
        if (!questionId?.trim()) fail(400, 'Missing questionId');
        return { document: ink.getDraft(questionId) };
      }
      case 'GET /ink/snapshot': {
        const id = params.get('id');
        if (!id?.trim()) fail(400, 'Missing snapshot id');
        return { document: ink.getSnapshot(id) };
      }
      case 'PUT /ink/draft':
        requireQuestion(body);
        if (!Object.hasOwn(body, 'document')) fail(400, 'Missing document');
        return ink.saveDraft(body.questionId, body.document);
      default:
        fail(404, '接口不存在。');
    }
  } catch (error) {
    error.status ||= 400;
    throw error;
  }
}

export function createPracticeService(options = {}) {
  const vaultDir =
    options.vaultDir ||
    process.env.WORKBENCH_VAULT_DIR ||
    process.env.VAULT_DIR ||
    DEFAULT_VAULT_DIR;
  const host = options.host || '127.0.0.1';
  const enableOtd = Boolean(options.enableOtd);
  let otdInstance = options.otd || null;
  let otdPromise = null;
  function getOtd() {
    if (otdInstance) return Promise.resolve(otdInstance);
    otdPromise ??= import('./otd.mjs').then(({ createOtdController }) => {
      otdInstance = createOtdController({ enabled: enableOtd });
      return otdInstance;
    });
    return otdPromise;
  }
  // Only load OTD eagerly if a crash-recovery baseline journal exists on disk.
  if (!otdInstance && enableOtd && fs.existsSync(OTD_BASELINE_FILE)) {
    void getOtd().catch(() => {});
  }
  const library = createPracticeLibrary(vaultDir, options);
  const { getRoadmaps, illustrations, navigation } = library;

  function bootstrap(bank, port, options) {
    return {
      source: bank.source,
      ...bank.bootstrap(options),
      server: {
        vaultDir,
        host,
        port,
        lanUrls: host === '0.0.0.0' ? getLanUrls(port) : [],
        statePath: bank.statePath,
      },
    };
  }

  async function dispatch(req, route, path, params) {
    const local = isLoopbackAddress(req.socket?.remoteAddress);
    if (path.startsWith('/otd/') && !local) {
      fail(403, '手绘板区域同步仅限本机访问。');
    }

    let body;
    if (['POST', 'PATCH', 'PUT'].includes(req.method)) {
      try {
        body = await readJsonBody(req, {
          maxBytes: 10 * 1024 * 1024,
          empty: 'allow',
        });
      } catch (error) {
        error.status ||= 400;
        throw error;
      }
    }
    if (path.startsWith('/agent/') && req.method === 'POST') {
      if (!local) fail(403, '互动图解仅限本机访问。');
      const name = path.slice('/agent/'.length);
      if (name === 'navigate') {
        const { tools } = await loadAgentTools();
        const input = tools.navigate.inputSchema.safeParse(body);
        if (!input.success) fail(400, '请检查导航参数。');
        return navigation.dispatch(input.data);
      }
      return illustrations.call(name, body);
    }
    if (path.startsWith('/otd/'))
      return tabletRequest(await getOtd(), route, params, body);

    const bank = library.forSource(params.get('source'));
    if (path.startsWith('/ink/'))
      return inkRequest(bank.ink, route, params, body);

    const port =
      req.socket?.localPort || Number(process.env.WORKBENCH_PORT || 5188);
    switch (route) {
      case 'GET /bootstrap': {
        const refresh = params.get('refresh') === '1';
        if (params.get('summary') === '1') return bank.summary(refresh);
        return bootstrap(bank, port, {
          refresh,
          knownQuestions: params.get('knownQuestions'),
        });
      }
      case 'POST /mock/reset':
        return bootstrap(library.resetMock(), port);
      case 'GET /knowledge': {
        const title = params.get('title') || '';
        const doc = readKnowledgeDoc(vaultDir, title);
        if (!doc) fail(404, `未找到知识笔记：${title}`);
        return doc;
      }
      case 'POST /questions':
        if (!body?.subject || !body.deck || !body.stem || !body.correctAnswer) {
          fail(400, '请填写完整的学科、题组、题干和参考答案');
        }
        return library.createQuestion(body);
      case 'POST /attempts':
        if (!body?.questionId || !body.outcome)
          fail(400, 'Missing questionId or outcome');
        return bank.recordAttempt(body);
      case 'PATCH /attempts/meta':
        if (!body?.questionId || !body.attemptId)
          fail(400, 'Missing questionId or attemptId');
        return bank.updateAttemptMeta(body);
      case 'POST /drafts':
        return bank.saveDraft(requireQuestion(body));
      case 'POST /fsrs/toggle':
        return bank.toggleFsrs(requireQuestion(body));
      case 'POST /star':
        return bank.toggleStar(requireQuestion(body));
      case 'POST /mistakes/resolve':
        return bank.resolveMistake(requireQuestion(body));
      case 'POST /sessions':
        return bank.recordSession(body);
      case 'PATCH /settings':
        return bank.updateSettings(body);
      case 'GET /roadmaps':
        return {
          source: bank.source,
          roadmaps: (await getRoadmaps()).list(bank.source),
        };
      case 'PUT /roadmaps':
        return (await getRoadmaps()).save(bank.source, body);
      case 'PATCH /roadmaps/milestone':
        return (await getRoadmaps()).updateMilestone(bank.source, body);
      case 'DELETE /roadmaps':
        return (await getRoadmaps()).remove(
          bank.source,
          params.get('id') || '',
        );
      default:
        fail(404, '接口不存在。');
    }
  }

  async function handle(req, res, { pathname, searchParams }) {
    const method = req.method || 'GET';
    if (method === 'GET' && pathname.startsWith('/vault-assets/')) {
      serveVaultAsset(res, vaultDir, pathname.slice('/vault-assets/'.length));
      return true;
    }
    if (!pathname.startsWith('/api/practice/')) return false;

    const path = pathname.slice('/api/practice'.length);
    const route = method + ' ' + path;
    const { origin, host } = req.headers;
    const allowedOrigin =
      origin === `http://${host}` || origin === 'tauri://localhost';
    if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(method) && !allowedOrigin) {
      sendJson(res, 403, { error: '请从工作台页面保存练习记录。' });
      return true;
    }
    if (route === 'GET /illustration' || route === 'GET /navigation') {
      if (
        !isLoopbackAddress(req.socket?.remoteAddress) ||
        (origin && !allowedOrigin)
      ) {
        res.writeHead(204).end();
      } else if (route === 'GET /navigation') {
        navigation.subscribe(res);
      } else {
        illustrations.subscribe(searchParams, res);
      }
      return true;
    }

    try {
      const result = await dispatch(req, route, path, searchParams);
      sendJson(res, route === 'POST /questions' ? 201 : 200, result);
    } catch (error) {
      if (!error.status) throw error;
      sendJson(res, error.status, { error: error.message });
    }
    return true;
  }

  return {
    handle,
    close() {
      library.close();
      otdInstance?.close();
    },
  };
}
