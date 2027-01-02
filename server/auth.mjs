import crypto from 'node:crypto';
import { readJsonBody, sendJson } from './http-json.mjs';

export const LAN_COOKIE_NAME = 'mw_lan_pair';

export function isLoopbackAddress(addr) {
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function parseCookies(header) {
  const map = new Map();
  if (!header) return map;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (!key) continue;
    try {
      map.set(key, decodeURIComponent(val));
    } catch {
      map.set(key, val);
    }
  }
  return map;
}

function safeTokenEqual(a, b) {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return (
    bufA.length > 0 &&
    bufA.length === bufB.length &&
    crypto.timingSafeEqual(bufA, bufB)
  );
}

function extractBearerToken(req) {
  const raw = req.headers?.authorization;
  if (typeof raw !== 'string') return '';
  const match = /^Bearer\s+(.+)$/i.exec(raw.trim());
  return match ? match[1].trim() : '';
}

function signSession(secret, nonce) {
  return crypto
    .createHmac('sha256', secret)
    .update(`lan-pair:${nonce}`)
    .digest('base64url');
}

export function createLanAuth({
  allowLan = false,
  lanToken = process.env.WORKBENCH_LAN_TOKEN,
  lanAuthEnabled = process.env.WORKBENCH_LAN_AUTH === '1',
} = {}) {
  const trimmedToken = typeof lanToken === 'string' ? lanToken.trim() : '';
  const enabled = Boolean(allowLan && (trimmedToken || lanAuthEnabled));
  const token = enabled
    ? trimmedToken || crypto.randomBytes(18).toString('base64url')
    : '';
  const cookieSecret = enabled
    ? crypto.createHash('sha256').update(`mw-cookie-secret:${token}`).digest()
    : null;

  function makeCookieValue() {
    const nonce = crypto.randomBytes(12).toString('base64url');
    return `${nonce}.${signSession(cookieSecret, nonce)}`;
  }

  function verifyCookieValue(value) {
    if (!value) return false;
    const dot = value.indexOf('.');
    if (dot <= 0) return false;
    const nonce = value.slice(0, dot);
    const sig = value.slice(dot + 1);
    return safeTokenEqual(sig, signSession(cookieSecret, nonce));
  }

  function isRequestLoopback(req) {
    return isLoopbackAddress(req.socket?.remoteAddress);
  }

  function isRequestAuthenticated(req) {
    if (!enabled || isRequestLoopback(req)) return true;
    if (req.headers?.origin === 'tauri://localhost') return true;
    const bearer = extractBearerToken(req);
    if (bearer && safeTokenEqual(bearer, token)) return true;
    const cookies = parseCookies(req.headers?.cookie);
    return verifyCookieValue(cookies.get(LAN_COOKIE_NAME));
  }

  function getStatus(req) {
    const isLoopback = isRequestLoopback(req);
    const authenticated = isRequestAuthenticated(req);
    return {
      enabled,
      authenticated,
      isLoopback,
      pairingRequired: enabled && !authenticated,
    };
  }

  async function handleAuthRoute(req, res, pathname) {
    if (!pathname.startsWith('/api/auth/')) return false;
    const method = req.method || 'GET';

    if (pathname === '/api/auth/status' && method === 'GET') {
      sendJson(res, 200, getStatus(req));
      return true;
    }

    if (pathname === '/api/auth/pair' && method === 'POST') {
      if (!enabled) {
        sendJson(res, 200, { ok: true, enabled: false, authenticated: true });
        return true;
      }
      let body;
      try {
        body = await readJsonBody(req, { maxBytes: 4096, label: '配对凭证' });
      } catch (error) {
        sendJson(res, 400, { error: error.message });
        return true;
      }
      const submitted =
        typeof body?.token === 'string' ? body.token.trim() : '';
      if (!submitted || !safeTokenEqual(submitted, token)) {
        sendJson(res, 401, { error: '配对口令无效，请核对后重试。' });
        return true;
      }
      const cookieVal = makeCookieValue();
      res.setHeader(
        'set-cookie',
        `${LAN_COOKIE_NAME}=${encodeURIComponent(cookieVal)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000`,
      );
      sendJson(res, 200, { ok: true, enabled: true, authenticated: true });
      return true;
    }

    if (pathname === '/api/auth/logout' && method === 'POST') {
      res.setHeader(
        'set-cookie',
        `${LAN_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`,
      );
      sendJson(res, 200, {
        ok: true,
        enabled,
        authenticated: !enabled || isRequestLoopback(req),
      });
      return true;
    }

    return false;
  }

  function enforce(req, res, pathname) {
    if (!enabled) return true;
    if (pathname === '/api/health' || pathname.startsWith('/api/auth/')) {
      return true;
    }
    if (isRequestAuthenticated(req)) return true;
    // Only gate API / vault-assets endpoints; allow static shell assets so the pairing screen can load.
    if (pathname.startsWith('/api/') || pathname.startsWith('/vault-assets/')) {
      sendJson(res, 401, {
        error: '局域网访问需要配对验证，请先输入配对口令。',
        pairingRequired: true,
      });
      return false;
    }
    return true;
  }

  return {
    enabled,
    get token() {
      return token;
    },
    isRequestAuthenticated,
    getStatus,
    handleAuthRoute,
    enforce,
  };
}
