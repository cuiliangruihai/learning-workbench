import { gzipSync } from 'node:zlib';

const JSON_GZIP_THRESHOLD = 2048;

export function acceptsGzip(header = '') {
  for (const entry of header.split(',')) {
    const [encoding, weight] = entry.split(';');
    if (encoding.trim().toLowerCase() !== 'gzip') continue;
    if (weight === undefined) return true;
    const match = /^\s*q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?)\s*$/i.exec(
      weight,
    );
    return Number(match?.[1]) > 0;
  }
  return false;
}

export function sendJson(res, status, payload) {
  const raw = Buffer.from(JSON.stringify(payload), 'utf8');
  const canGzip =
    raw.length >= JSON_GZIP_THRESHOLD &&
    acceptsGzip(res.req?.headers?.['accept-encoding']);
  const body = canGzip ? gzipSync(raw, { level: 1 }) : raw;
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
    ...(canGzip && { 'content-encoding': 'gzip', vary: 'Accept-Encoding' }),
  });
  res.end(body);
}

export async function readJsonBody(req, { maxBytes, label, empty = 'reject' }) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw Object.assign(new Error((label ?? '请求内容') + '过大。'), {
        status: 413,
      });
    }
    chunks.push(buf);
  }

  // A UTF-8 character may straddle network chunks. Decode only after joining.
  const raw = Buffer.concat(chunks, total).toString('utf8');
  if (empty === 'allow' && !raw) return {};
  if (empty === 'allow-blank' && !raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw Object.assign(new Error((label ?? '请求体') + '须为 JSON。'), {
      status: 400,
    });
  }
}
