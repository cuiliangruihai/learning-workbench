import { describe, expect, it, vi } from "vitest";
import { computeStrokeBBox, type InkStroke } from "@workbench/ink-kit";
import {
  diffSpelling,
  normalizeSpellingCompare,
  recognizeHandwritingPng,
  renderStrokesToOcrPng,
} from "../ocrClient";
import {
  fetchEnglishItem,
  fetchEnglishPracticeTasks,
  fetchEnglishTodaySummary,
  getCachedEnglishPronunciation,
  lookupEnglishPronunciation,
  playEnglishAudioUrl,
  prefetchSavedEnglishPronunciation,
  stopEnglishAudio,
  submitEnglishTask,
} from "../api";

function makeStroke(points: number[], width = 2.5): InkStroke {
  return {
    id: `ocr-${points[0]}`,
    tool: "pen",
    color: "ink",
    width,
    points,
    bbox: computeStrokeBBox(points, width),
    createdAt: 1,
  };
}

describe("ocrClient", () => {
  it("renders tight OCR PNG, clamps ultra-wide strokes, and handles empty or missing context", () => {
    expect(renderStrokesToOcrPng([])).toBeNull();

    const normal = makeStroke([20, 30, 0.5, 160, 90, 0.7]);
    const url = renderStrokesToOcrPng([normal]);
    expect(url).toMatch(/^data:image\/png;base64,/);

    const wide = makeStroke([0, 10, 0.5, 1600, 40, 0.7]);
    expect(renderStrokesToOcrPng([wide])).toMatch(/^data:image\/png;base64,/);

    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValueOnce(null);
    expect(renderStrokesToOcrPng([normal])).toBeNull();
  });

  it("posts OCR payloads and surfaces server or status errors", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          text: "approach",
          rawText: "approach",
          candidates: ["approach"],
          confidence: 0.96,
          latencyMs: 32,
          engine: "apple-vision",
        }),
      )
      .mockResolvedValueOnce(Response.json({ error: "不支持" }, { status: 501 }))
      .mockResolvedValueOnce(new Response("bad gateway", { status: 502 }));
    vi.stubGlobal("fetch", fetchMock);

    const ok = await recognizeHandwritingPng("data:image/png;base64,AAA");
    expect(ok.text).toBe("approach");
    await expect(recognizeHandwritingPng("data:image/png;base64,AAA")).rejects.toThrow("不支持");
    await expect(recognizeHandwritingPng("data:image/png;base64,AAA")).rejects.toThrow(
      "无法识别笔迹，重画或切到键盘。",
    );
  });

  it("computes LCS spelling diff tokens and normalizes whitespace/case", () => {
    expect(diffSpelling("aproach", "approach")).toEqual([
      { char: "a", kind: "match" },
      { char: "p", kind: "match" },
      { char: "p", kind: "missing" },
      { char: "r", kind: "match" },
      { char: "o", kind: "match" },
      { char: "a", kind: "match" },
      { char: "c", kind: "match" },
      { char: "h", kind: "match" },
    ]);
    const swapped = diffSpelling("recieve", "receive");
    expect(swapped).toContainEqual({ char: "e", kind: "missing" });
    expect(swapped).toContainEqual({ char: "e", kind: "extra" });
    expect(normalizeSpellingCompare("  In   Spite  of ")).toBe("in spite of");
  });
});

describe("english api & audio playback", () => {
  it("calls today, skill tasks, submit, item endpoints and preserves HTTP status on errors", async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        urls.push(url);
        if (url.includes("missing")) {
          return Response.json({ detail: "词条不存在" }, { status: 404 });
        }
        return Response.json({ ok: true });
      }),
    );

    await fetchEnglishTodaySummary();
    await fetchEnglishPracticeTasks("mixed");
    await fetchEnglishPracticeTasks("listening");
    await submitEnglishTask("t/1", { user_answer: "resilient" });
    await fetchEnglishItem("item-1");

    expect(urls).toEqual([
      "/api/english/today?include_tasks=false",
      "/api/english/today",
      "/api/english/today?skill=listening",
      "/api/english/tasks/t%2F1/submit",
      "/api/english/items/item-1",
    ]);

    await expect(fetchEnglishItem("missing")).rejects.toMatchObject({
      message: "词条不存在",
      status: 404,
    });
  });

  it("deduplicates in-flight pronunciation lookups, caches results, supports fresh bypass, and prefetches saved audio", async () => {
    let resolveLookup!: (res: Response) => void;
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            resolveLookup = resolve;
          }),
      )
      .mockResolvedValueOnce(
        Response.json({
          provider: "live",
          word: "tenacious",
          phonetics: [
            { audio_url: "/api/english/audio/tenacious-v2.mp3", phonetic: "/təˈneɪʃəs/" },
          ],
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          provider: "saved",
          word: "lucid",
          phonetics: [{ audio_url: "/api/english/audio/lucid.mp3", phonetic: "/ˈluːsɪd/" }],
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const p1 = lookupEnglishPronunciation("Tenacious");
    const p2 = lookupEnglishPronunciation("tenacious");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    resolveLookup(
      Response.json({
        provider: "cache",
        word: "tenacious",
        phonetics: [{ audio_url: "/api/english/audio/tenacious.mp3", phonetic: "/təˈneɪʃəs/" }],
      }),
    );
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.phonetics[0].audio_url).toBe("/api/english/audio/tenacious.mp3");
    expect(r2).toEqual(r1);
    expect(getCachedEnglishPronunciation("TENACIOUS")?.audio_url).toBe(
      "/api/english/audio/tenacious.mp3",
    );
    expect(getCachedEnglishPronunciation("   ")).toBeNull();

    // Cached lookup does not issue a second fetch.
    const cached = await lookupEnglishPronunciation("tenacious");
    expect(cached.saved).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // fresh: true bypasses cache and updates it.
    const fresh = await lookupEnglishPronunciation("tenacious", { fresh: true });
    expect(fresh.phonetics[0].audio_url).toBe("/api/english/audio/tenacious-v2.mp3");
    expect(getCachedEnglishPronunciation("tenacious")?.audio_url).toBe(
      "/api/english/audio/tenacious-v2.mp3",
    );

    // Prefetch caches saved audio and ignores blank/duplicate terms.
    prefetchSavedEnglishPronunciation("");
    prefetchSavedEnglishPronunciation("lucid");
    prefetchSavedEnglishPronunciation("lucid");
    await vi.waitFor(() => {
      expect(getCachedEnglishPronunciation("lucid")?.audio_url).toBe(
        "/api/english/audio/lucid.mp3",
      );
    });
  });

  it("plays, aborts, stops, and handles errors in playEnglishAudioUrl", async () => {
    const instances: FakeAudio[] = [];
    class FakeAudio extends EventTarget {
      src: string;
      currentTime = 1;
      paused = false;
      playResult: Promise<void> = Promise.resolve();
      constructor(src: string) {
        super();
        this.src = src;
        instances.push(this);
      }
      play() {
        return this.playResult;
      }
      pause() {
        this.paused = true;
      }
    }
    vi.stubGlobal("Audio", FakeAudio);

    const states: boolean[] = [];
    const done = playEnglishAudioUrl("/api/english/audio/a.mp3", {
      onPlayingChange: (v) => states.push(v),
    });
    expect(instances[0].src).toBe("/api/english/audio/a.mp3");
    instances[0].dispatchEvent(new Event("ended"));
    await done;
    expect(states).toEqual([true, false]);

    // Abort stops playback cleanly.
    const ac = new AbortController();
    const aborted = playEnglishAudioUrl("https://cdn.example/b.mp3", { signal: ac.signal });
    expect(instances[1].src).toBe("https://cdn.example/b.mp3");
    ac.abort();
    await aborted;
    expect(instances[1].paused).toBe(true);

    // Pre-aborted signal resolves immediately without creating Audio.
    await playEnglishAudioUrl("/api/english/audio/skip.mp3", { signal: ac.signal });
    expect(instances).toHaveLength(2);

    // Media error rejects cleanly.
    const failed = playEnglishAudioUrl("/api/english/audio/bad.mp3");
    instances[2].dispatchEvent(new Event("error"));
    await expect(failed).rejects.toThrow("发音播放失败");

    // stopEnglishAudio pauses currently playing audio.
    const playing = playEnglishAudioUrl("/api/english/audio/stop.mp3");
    stopEnglishAudio();
    expect(instances[3].paused).toBe(true);
    instances[3].dispatchEvent(new Event("ended"));
    await playing;
  });

  it("requests mp3 transcode for local .ogg pronunciation audio when browser cannot play ogg", async () => {
    const instances: NoOggAudio[] = [];
    class NoOggAudio extends EventTarget {
      src: string;
      constructor(src = "") {
        super();
        this.src = src;
        if (src) instances.push(this);
      }
      canPlayType() {
        return "";
      }
      play() {
        return Promise.resolve();
      }
      pause() {}
    }
    vi.stubGlobal("Audio", NoOggAudio);

    const p1 = playEnglishAudioUrl("/api/english/pronunciation-audio/4b8d8f1085080c81.ogg");
    expect(instances[0].src).toBe(
      "/api/english/pronunciation-audio/4b8d8f1085080c81.ogg?format=mp3",
    );
    instances[0].dispatchEvent(new Event("ended"));
    await p1;

    const p2 = playEnglishAudioUrl("/api/english/pronunciation-audio/f7c60c841c6fd48b.wav");
    expect(instances[1].src).toBe("/api/english/pronunciation-audio/f7c60c841c6fd48b.wav");
    instances[1].dispatchEvent(new Event("ended"));
    await p2;
  });
});
