import { serviceOrigin } from "@/contracts/serviceOrigin";
import type {
  EnglishItem,
  EnglishModeKey,
  EnglishPracticeResult,
  EnglishPronunciationAudio,
  EnglishPronunciationLookup,
  EnglishTodayResponse,
} from "./types";

const MAX_AUDIO_CACHE = 200;
const audioCache = new Map<string, EnglishPronunciationAudio>();
const inFlightAudio = new Map<string, Promise<EnglishPronunciationLookup>>();
const prefetchedTerms = new Set<string>();

export function formatEnglishError(err: unknown, fallback: string): string {
  if (err instanceof Error) {
    const msg = err.message.trim();
    if (/[\u4e00-\u9fff]/.test(msg) && !/^请求失败\s*\(\d+\)$/.test(msg)) {
      return msg.replace(/^请(?=[\u4e00-\u9fff])/, "");
    }
  }
  console.warn("[English]", err);
  return fallback;
}

async function englishRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${serviceOrigin}${path}`, {
    ...init,
    headers: init?.body ? { "Content-Type": "application/json", ...init.headers } : init?.headers,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    console.warn(`[English] HTTP ${response.status} for ${path}`);
    throw Object.assign(new Error(data.error || data.detail || "英语服务响应异常，重试一次。"), {
      status: response.status,
    });
  }
  return data as T;
}

export function fetchEnglishTodaySummary(signal?: AbortSignal): Promise<EnglishTodayResponse> {
  return englishRequest<EnglishTodayResponse>("/api/english/today?include_tasks=false", {
    signal,
  });
}

export function fetchEnglishPracticeTasks(
  mode: EnglishModeKey,
  signal?: AbortSignal,
): Promise<EnglishTodayResponse> {
  const query = mode === "mixed" ? "" : `?skill=${encodeURIComponent(mode)}`;
  return englishRequest<EnglishTodayResponse>(`/api/english/today${query}`, { signal });
}

export function submitEnglishTask(
  taskId: string,
  payload: { user_answer?: string; self_rating?: string },
): Promise<EnglishPracticeResult> {
  return englishRequest<EnglishPracticeResult>(
    `/api/english/tasks/${encodeURIComponent(taskId)}/submit`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function fetchEnglishItem(itemId: string, signal?: AbortSignal): Promise<EnglishItem> {
  return englishRequest<EnglishItem>(`/api/english/items/${encodeURIComponent(itemId)}`, {
    signal,
  });
}

function storeCachedRecording(key: string, recording: EnglishPronunciationAudio) {
  if (audioCache.has(key)) audioCache.delete(key);
  else if (audioCache.size >= MAX_AUDIO_CACHE) {
    const oldest = audioCache.keys().next().value;
    if (oldest !== undefined) audioCache.delete(oldest);
  }
  audioCache.set(key, recording);
}

export function getCachedEnglishPronunciation(term: string): EnglishPronunciationAudio | null {
  const key = term.trim().toLowerCase();
  return key ? (audioCache.get(key) ?? null) : null;
}

export function lookupEnglishPronunciation(
  term: string,
  options: { fresh?: boolean } = {},
): Promise<EnglishPronunciationLookup> {
  const clean = term.trim();
  const key = clean.toLowerCase();
  if (!options.fresh) {
    const cached = audioCache.get(key);
    if (cached) {
      return Promise.resolve({
        provider: "cache",
        word: clean,
        phonetics: [cached],
        saved: true,
      });
    }
    const existing = inFlightAudio.get(key);
    if (existing) return existing;
  }

  const pending = englishRequest<EnglishPronunciationLookup>(
    `/api/english/pronunciation?text=${encodeURIComponent(clean)}`,
  )
    .then((result) => {
      const recording = result.phonetics?.[0];
      if (recording) storeCachedRecording(key, recording);
      return result;
    })
    .finally(() => {
      if (inFlightAudio.get(key) === pending) inFlightAudio.delete(key);
    });

  if (!options.fresh) inFlightAudio.set(key, pending);
  return pending;
}

export function prefetchSavedEnglishPronunciation(term: string | null | undefined): void {
  if (!term) return;
  const clean = term.trim();
  const key = clean.toLowerCase();
  if (!key || audioCache.has(key) || prefetchedTerms.has(key)) return;
  prefetchedTerms.add(key);
  void englishRequest<EnglishPronunciationLookup>(
    `/api/english/pronunciation/saved?text=${encodeURIComponent(clean)}`,
  )
    .then((result) => {
      const recording = result.phonetics?.[0];
      if (recording) storeCachedRecording(key, recording);
    })
    .catch(() => {});
}

let activeAudioEl: HTMLAudioElement | null = null;

export function stopEnglishAudio(): void {
  if (activeAudioEl) {
    try {
      activeAudioEl.pause();
      activeAudioEl.currentTime = 0;
    } catch {
      // Ignore media pause errors.
    }
    activeAudioEl = null;
  }
}

function canPlayOggAudio(): boolean {
  if (typeof Audio === "undefined") return true;
  try {
    const probe = new Audio();
    if (typeof probe.canPlayType !== "function") return true;
    return probe.canPlayType('audio/ogg; codecs="vorbis"') !== "";
  } catch {
    return true;
  }
}

function resolvePlayableAudioUrl(rawUrl: string): string {
  const base =
    rawUrl.startsWith("http://") || rawUrl.startsWith("https://")
      ? rawUrl
      : `${serviceOrigin}${rawUrl}`;
  try {
    const parsed = new URL(base, "http://127.0.0.1");
    if (
      parsed.pathname.startsWith("/api/english/pronunciation-audio/") &&
      parsed.pathname.toLowerCase().endsWith(".ogg") &&
      !parsed.searchParams.has("format") &&
      !canPlayOggAudio()
    ) {
      parsed.searchParams.set("format", "mp3");
      return base.startsWith("http://") || base.startsWith("https://")
        ? parsed.href
        : `${parsed.pathname}${parsed.search}`;
    }
  } catch {
    // Fall back to original URL if parsing fails.
  }
  return base;
}

export function playEnglishAudioUrl(
  rawUrl: string,
  options: { signal?: AbortSignal; onPlayingChange?: (playing: boolean) => void } = {},
): Promise<void> {
  stopEnglishAudio();
  if (options.signal?.aborted || typeof Audio === "undefined") {
    return Promise.resolve();
  }
  const resolved = resolvePlayableAudioUrl(rawUrl);

  return new Promise((resolve, reject) => {
    const audio = new Audio(resolved);
    activeAudioEl = audio;

    const cleanup = () => {
      options.signal?.removeEventListener("abort", onAbort);
      if (activeAudioEl === audio) activeAudioEl = null;
      options.onPlayingChange?.(false);
    };

    const onAbort = () => {
      try {
        audio.pause();
      } catch {
        // Ignore abort pause errors.
      }
      cleanup();
      resolve();
    };

    audio.addEventListener("ended", () => {
      cleanup();
      resolve();
    });
    audio.addEventListener("error", () => {
      cleanup();
      reject(new Error("发音播放失败"));
    });
    options.signal?.addEventListener("abort", onAbort, { once: true });

    options.onPlayingChange?.(true);
    audio.play().catch((err) => {
      cleanup();
      reject(err instanceof Error ? err : new Error("发音播放失败"));
    });
  });
}
