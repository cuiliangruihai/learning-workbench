import type { CaptureResult, Properties } from "posthog-js";

const URL_KEYS = ["$current_url", "$referrer", "$initial_current_url", "$initial_referrer"];
const LOCAL_PATH_PATTERN =
  /(?:\/Users\/|\/home\/|\/private\/|\/var\/folders\/|(?<![A-Za-z0-9_-])[A-Za-z]:(?:\\|\/(?!\/)))[^\s"'`)\]}]+/g;

export const FORBIDDEN_PROPERTY_KEYS = [
  "text",
  "content",
  "body",
  "title",
  "markdown",
  "filename",
  "file_name",
  "fileName",
  "file_path",
  "filePath",
  "note_path",
  "notePath",
  "note_title",
  "noteTitle",
  "vault_root",
  "vaultRoot",
  "deck_name",
  "deckName",
  "deck_path",
  "deckPath",
  "todo_text",
  "todoText",
  "stuck_note",
  "stuckNote",
  "front",
  "back",
  "query",
  "search_query",
  "searchQuery",
  "raw_url",
  "rawUrl",
  "full_url",
  "fullUrl",
  "url",
  "email",
  "password",
  "token",
  "secret",
  "api_key",
  "apiKey",
] as const;

const FORBIDDEN_KEY_LOWER_SET = new Set<string>(
  FORBIDDEN_PROPERTY_KEYS.map((key) => key.toLowerCase()),
);

const MAX_SANITIZE_DEPTH = 6;
// PostHog attaches ingestion envelope fields on result.properties before running before_send.
const POSTHOG_RESERVED_TOP_LEVEL_KEYS = new Set(["token", "distinct_id"]);

export function isForbiddenPropertyKey(key: string): boolean {
  if (key.startsWith("$")) return false;
  return FORBIDDEN_KEY_LOWER_SET.has(key.toLowerCase());
}

export function redactLocalPaths(value: string): string {
  return value.replace(LOCAL_PATH_PATTERN, "[local-path]");
}

export function sanitizeUrl(raw: string): string {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === "file:") {
      return redactLocalPaths(`${parsed.protocol}//${parsed.pathname}`);
    }
    const base =
      parsed.origin !== "null"
        ? `${parsed.origin}${parsed.pathname}`
        : `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
    return redactLocalPaths(base);
  } catch {
    return redactLocalPaths(raw.split(/[?#]/, 1)[0] ?? "");
  }
}

function sanitizeUnknownValue(value: unknown, depth: number): unknown {
  if (typeof value === "string") {
    return redactLocalPaths(value);
  }
  if (
    value === null ||
    value === undefined ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (depth >= MAX_SANITIZE_DEPTH) {
    return undefined;
  }
  if (Array.isArray(value)) {
    return value
      .map((item) => sanitizeUnknownValue(item, depth + 1))
      .filter((item) => item !== undefined);
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      if (isForbiddenPropertyKey(key)) continue;
      if (nested === undefined) continue;
      const sanitized = sanitizeUnknownValue(nested, depth + 1);
      if (sanitized !== undefined) {
        out[key] = sanitized;
      }
    }
    return out;
  }
  return undefined;
}

export function sanitizeCustomProperties(
  properties: Record<string, unknown>,
): Record<string, unknown> {
  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(properties)) {
    if (isForbiddenPropertyKey(key)) continue;
    if (key === "$el_text") continue;
    if (value === undefined) continue;
    const next = sanitizeUnknownValue(value, 0);
    if (next !== undefined) {
      sanitized[key] = next;
    }
  }
  return sanitized;
}

function sanitizeExceptionEntry(entry: unknown): unknown {
  if (!entry || typeof entry !== "object") return entry;
  const item = entry as Record<string, unknown>;
  const next: Record<string, unknown> = { ...item };

  if (typeof next.value === "string") {
    next.value = redactLocalPaths(next.value);
  }

  if (next.stacktrace && typeof next.stacktrace === "object") {
    const stacktrace = next.stacktrace as Record<string, unknown>;
    if (Array.isArray(stacktrace.frames)) {
      next.stacktrace = {
        ...stacktrace,
        frames: stacktrace.frames.map((frame) => {
          if (!frame || typeof frame !== "object") return frame;
          const record = { ...(frame as Record<string, unknown>) };
          if (typeof record.filename === "string") {
            record.filename = redactLocalPaths(record.filename);
          }
          if (typeof record.abs_path === "string") {
            record.abs_path = redactLocalPaths(record.abs_path);
          }
          return record;
        }),
      };
    }
  }

  return next;
}

export function sanitizeEvent(result: CaptureResult): CaptureResult {
  const properties: Properties = {};

  for (const [key, value] of Object.entries(result.properties ?? {})) {
    if (key === "$el_text") continue;
    if (POSTHOG_RESERVED_TOP_LEVEL_KEYS.has(key)) {
      properties[key] = value;
      continue;
    }
    if (isForbiddenPropertyKey(key)) continue;

    if (key.startsWith("$")) {
      properties[key] = value;
    } else if (value !== undefined) {
      const sanitized = sanitizeUnknownValue(value, 0);
      if (sanitized !== undefined) {
        properties[key] = sanitized;
      }
    }
  }

  for (const key of URL_KEYS) {
    if (typeof properties[key] === "string") {
      properties[key] = sanitizeUrl(properties[key]);
    }
  }

  // Belt-and-suspenders privacy: never forward clicked text or arbitrary DOM attributes.
  if (result.event === "$autocapture" || result.event === "$rageclick") {
    delete properties.$el_text;
    if (Array.isArray(properties.$elements)) {
      properties.$elements = properties.$elements.map((el) => {
        if (!el || typeof el !== "object") return el;
        const next: Record<string, unknown> = {};
        for (const [key, val] of Object.entries(el as Record<string, unknown>)) {
          if (key === "$el_text" || key.startsWith("attr__")) continue;
          next[key] = val;
        }
        return next;
      });
    }
  }

  if (result.event === "$exception") {
    if (typeof properties.$exception_message === "string") {
      properties.$exception_message = redactLocalPaths(properties.$exception_message);
    }
    if (Array.isArray(properties.$exception_list)) {
      properties.$exception_list = properties.$exception_list.map(sanitizeExceptionEntry);
    }
  }

  return { ...result, properties };
}
