import { readJsonBody, sendJson } from '../http-json.mjs';
import { isLoopbackAddress } from '../auth.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPracticeLibrary } from './library.mjs';
import {
  listVaultBooks,
  readBookProgress,
  saveBookProgress,
  serveBookCover,
  serveBookFile,
} from './books.mjs';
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

async function fetchEnglishTodaySafe(getEnglishApiUrl) {
  if (typeof getEnglishApiUrl !== 'function') return null;
  const raw = getEnglishApiUrl();
  if (!raw || typeof raw !== 'string') return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const url = new URL('api/practice/today?include_tasks=false', raw);
    const res = await fetch(url.href, {
      redirect: 'manual',
      signal: controller.signal,
      headers: { accept: 'application/json' },
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data && typeof data === 'object' ? data : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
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
  const getEnglishApiUrl = options.getEnglishApiUrl || null;
  const getOcr = options.getOcr || null;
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
  const { getRoadmaps, illustrations, navigation, workspaceStore } = library;
  const bookProgressPath =
    options.bookProgressPath ||
    path.join(
      path.dirname(library.forSource('real').statePath),
      'book-progress.json',
    );

  function bootstrap(bank, port, opts) {
    return {
      source: bank.source,
      ...bank.bootstrap(opts),
      server: {
        vaultDir,
        host,
        port,
        lanUrls: host === '0.0.0.0' ? getLanUrls(port) : [],
        statePath: bank.statePath,
      },
    };
  }

  async function dispatch(req, route, subPath, params) {
    const local = isLoopbackAddress(req.socket?.remoteAddress);
    if (subPath.startsWith('/otd/') && !local) {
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
    if (subPath.startsWith('/agent/') && req.method === 'POST') {
      if (!local) fail(403, '互动图解仅限本机访问。');
      const name = subPath.slice('/agent/'.length);
      if (name === 'navigate') {
        const { tools } = await loadAgentTools();
        const input = tools.navigate.inputSchema.safeParse(body);
        if (!input.success) fail(400, '请检查导航参数。');
        return navigation.dispatch(input.data);
      }
      return illustrations.call(name, body);
    }
    if (route === 'DELETE /illustration') {
      if (!local) fail(403, '互动图解仅限本机访问。');
      return illustrations.removePage(params.get('pageId'));
    }
    if (subPath.startsWith('/otd/'))
      return tabletRequest(await getOtd(), route, params, body);

    const bank = library.forSource(params.get('source'));
    if (subPath.startsWith('/ink/'))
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
      case 'GET /insights': {
        const englishToday =
          bank.source === 'vault'
            ? await fetchEnglishTodaySafe(getEnglishApiUrl)
            : null;
        return bank.insights({ englishToday });
      }
      case 'GET /signals':
        return bank.signals();
      case 'GET /questions/search':
        return bank.searchQuestions({
          query: params.get('q') || '',
          subject: params.get('subject') || '',
          scope: params.get('scope') || 'all',
          limit: Number(params.get('limit')) || 20,
          offset: Number(params.get('offset')) || 0,
        });
      case 'GET /books':
        return listVaultBooks(vaultDir);
      case 'GET /books/progress':
        return readBookProgress(bookProgressPath);
      case 'PUT /books/progress': {
        const result = saveBookProgress(bookProgressPath, body);
        if (!result.ok) fail(400, result.error);
        return result;
      }
      case 'GET /books/highlights':
        return workspaceStore.getBookHighlights(params.get('bookKey') || '');
      case 'PUT /books/highlights':
        return workspaceStore.saveBookHighlights(
          params.get('bookKey') || body?.bookKey || '',
          body,
        );
      case 'GET /books/annotations':
        return workspaceStore.getBookAnnotations(
          params.get('bookKey') || '',
          params.get('scope') || 'notes',
        );
      case 'PUT /books/annotations':
        return workspaceStore.saveBookAnnotations(
          params.get('bookKey') || body?.bookKey || '',
          body,
          params.get('scope') || body?.scope || 'notes',
        );
      case 'GET /workspace/state':
        return workspaceStore.getWorkspaceState();
      case 'PUT /workspace/state':
        return workspaceStore.saveWorkspaceState(body);
      case 'GET /sessions/sync': {
        const sessionId = params.get('sessionId');
        if (sessionId) {
          const session = workspaceStore.getToolSession(sessionId);
          if (!session) fail(404, '未找到该工具会话。');
          return { session };
        }
        return {
          sessions: workspaceStore.listToolSessions({
            kind: params.get('kind') || '',
          }),
        };
      }
      case 'PUT /sessions/sync':
        return workspaceStore.saveToolSession(body, params.get('sessionId'));
      case 'DELETE /sessions/sync':
        return workspaceStore.deleteToolSession(params.get('sessionId') || '');
      case 'GET /proposals':
        return illustrations.proposals.listProposals(
          bank.source,
          params.get('status') || 'pending',
        );
      case 'POST /proposals':
        return {
          proposal: illustrations.proposals.createProposal({
            ...(body && typeof body === 'object' ? body : {}),
            source: body?.source || bank.source,
          }),
        };
      case 'POST /proposals/approve':
        return illustrations.proposals.approveProposal(
          body?.id,
          body,
          async ({
            proposal,
            source: propSource,
            kind,
            recommendedStrategy,
            questionsToCreate,
          }) => {
            const sourcePaths = [];
            let createdCount = 0;
            if (propSource === 'vault' && questionsToCreate.length > 0) {
              for (const qInput of questionsToCreate) {
                const created = library.createQuestion(qInput);
                if (created?.sourcePath) sourcePaths.push(created.sourcePath);
                createdCount++;
              }
            } else {
              createdCount = questionsToCreate.length;
            }
            let strategyApplied;
            if (kind === 'strategy' && recommendedStrategy !== 'skip') {
              const targetQid =
                proposal.questionId || proposal.targetQuestionId;
              if (targetQid) {
                library.forSource(propSource).toggleFsrs({
                  questionId: targetQid,
                  enabled: recommendedStrategy === 'fsrs',
                });
                strategyApplied = true;
              }
            }
            return { createdCount, sourcePaths, strategyApplied };
          },
        );
      case 'POST /proposals/reject':
        return illustrations.proposals.rejectProposal(body?.id, body?.reason);
      case 'GET /study-context':
        return illustrations.getStudyContext(bank.source);
      case 'POST /study-context':
      case 'PUT /study-context':
        return illustrations.updateStudyContext({
          ...(body && typeof body === 'object' ? body : {}),
          source: body?.source || bank.source,
        });
      case 'POST /ocr': {
        if (!getOcr) fail(501, '本机手写识别未启用。');
        const ocr = await getOcr();
        const mode = typeof body?.mode === 'string' ? body.mode : 'math';
        const ocrOpts = { mode };
        if (Array.isArray(body?.languages)) ocrOpts.languages = body.languages;
        if (typeof body?.usesLanguageCorrection === 'boolean') {
          ocrOpts.usesLanguageCorrection = body.usesLanguageCorrection;
        }
        try {
          return await ocr.recognizePngBase64(body?.pngBase64, ocrOpts);
        } catch (error) {
          error.status ||= 500;
          throw error;
        }
      }
      case 'POST /questions':
        if (!body?.subject || !body.deck || !body.stem || !body.correctAnswer) {
          fail(400, '请填写完整的学科、题组、题干和参考答案');
        }
        return library.createQuestion(body);
      case 'DELETE /deck': {
        if ((params.get('source') || 'vault') !== 'vault') {
          fail(400, '仅支持删除真实题库中的题组。');
        }
        const sourcePath = params.get('sourcePath') || '';
        if (!sourcePath.trim()) fail(400, '缺少题组文件路径。');
        return library.deleteDeck(sourcePath);
      }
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
    if (
      (method === 'GET' || method === 'HEAD') &&
      pathname.startsWith('/vault-assets/')
    ) {
      serveVaultAsset(res, vaultDir, pathname.slice('/vault-assets/'.length));
      return true;
    }
    if (!pathname.startsWith('/api/practice/')) return false;

    const subPath = pathname.slice('/api/practice'.length);
    const route = method + ' ' + subPath;
    const { origin, host: reqHost } = req.headers;
    const allowedOrigin =
      origin === `http://${reqHost}` || origin === 'tauri://localhost';
    if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(method) && !allowedOrigin) {
      sendJson(res, 403, { error: '请从工作台页面保存练习记录。' });
      return true;
    }
    if (method === 'GET' && route === 'GET /books/cover') {
      await serveBookCover(res, vaultDir, searchParams.get('path') || '');
      return true;
    }
    if (
      (method === 'GET' || method === 'HEAD') &&
      route === `${method} /books/file`
    ) {
      serveBookFile(res, vaultDir, searchParams.get('path') || '');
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
      const result = await dispatch(req, route, subPath, searchParams);
      const created =
        route === 'POST /questions' || route === 'POST /proposals';
      sendJson(res, created ? 201 : 200, result);
    } catch (error) {
      if (!error.status) throw error;
      sendJson(res, error.status, {
        error: error.message,
        ...(error.current ? { current: error.current } : {}),
        ...(error.session ? { session: error.session } : {}),
      });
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
