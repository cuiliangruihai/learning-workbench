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

async function englishRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${serviceOrigin}${path}`, {
    ...init,
    headers: init?.body ? { "Content-Type": "application/json", ...init.headers } : init?.headers,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw Object.assign(new Error(data.error || data.detail || `请求失败 (${response.status})`), {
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

export function playEnglishAudioUrl(
  rawUrl: string,
  options: { signal?: AbortSignal; onPlayingChange?: (playing: boolean) => void } = {},
): Promise<void> {
  stopEnglishAudio();
  if (options.signal?.aborted || typeof Audio === "undefined") {
    return Promise.resolve();
  }
  const resolved =
    rawUrl.startsWith("http://") || rawUrl.startsWith("https://")
      ? rawUrl
      : `${serviceOrigin}${rawUrl}`;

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
