import { randomUUID } from 'node:crypto';
import { createSwiftService, swiftServicePaths } from '../swift-service.mjs';

const paths = swiftServicePaths('handwriting-ocr');
const OCR_IDLE_MS = 60_000;
export const {
  corePath: DEFAULT_OCR_CORE,
  sourcePath: DEFAULT_OCR_SOURCE,
  binaryPath: DEFAULT_OCR_BINARY,
} = paths;

export function normalizeEnglishSpelling(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u2018\u2019\u02BC`]/g, "'")
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.,;:!?]+|[.,;:!?]+$/g, '')
    .trim();
}

export function createHandwritingOcr(options = {}) {
  const service = createSwiftService(options, {
    ...paths,
    compileTimeoutMs: 45_000,
    commandTimeoutMs: 8_000,
    errors: {
      unsupported: () =>
        Object.assign(
          new Error('当前系统不支持 macOS Apple Vision 手写识别。'),
          { status: 501 },
        ),
      startup: (first) => first?.message || '本机手写识别服务启动失败。',
      notReady: '本机手写识别服务未就绪。',
      timeout: '本机手写识别响应超时，请重试。',
      closed: '本机手写识别进程已退出。',
      exited: '本机手写识别进程意外退出。',
    },
  });
  let queueTail = Promise.resolve();
  let idleTimer;

  function close() {
    clearTimeout(idleTimer);
    service.close();
  }

  async function recognizePngBase64(pngBase64) {
    if (typeof pngBase64 !== 'string' || !pngBase64.trim()) {
      throw Object.assign(new Error('缺少手写图片数据。'), { status: 400 });
    }
    const run = queueTail.then(async () => {
      // Keep Vision warm between words, but never time out an active recognition.
      clearTimeout(idleTimer);
      const response = await service.send({ id: randomUUID(), pngBase64 });
      idleTimer = setTimeout(close, OCR_IDLE_MS);
      idleTimer.unref();
      if (response?.type === 'error') {
        throw Object.assign(
          new Error(response.message || '手写识别失败，请重试。'),
          { status: 422 },
        );
      }
      const rawText =
        typeof response?.rawText === 'string' ? response.rawText : '';
      const rawCandidates = Array.isArray(response?.candidates)
        ? response.candidates
        : [];
      const seen = new Set();
      const candidates = [];
      for (const item of [rawText, ...rawCandidates]) {
        const cleaned = normalizeEnglishSpelling(item);
        if (!cleaned) continue;
        const key = cleaned.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        candidates.push(cleaned);
      }
      return {
        text: candidates[0] || '',
        rawText,
        candidates: candidates.slice(0, 4),
        confidence:
          typeof response?.confidence === 'number' ? response.confidence : 0,
        latencyMs:
          typeof response?.latencyMs === 'number' ? response.latencyMs : 0,
        engine: 'apple-vision',
      };
    });
    queueTail = run.catch(() => {});
    return run;
  }

  return {
    isSupported: service.isSupported,
    recognizePngBase64,
    close,
  };
}
