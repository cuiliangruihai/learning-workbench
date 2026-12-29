import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InkStroke } from "@workbench/ink-kit";
import { useSpellingOcr } from "../useSpellingOcr";
import type { HandwritingOcrResponse } from "../ocrClient";

const SAMPLE_STROKE: InkStroke = {
  id: "s1",
  tool: "pen",
  color: "ink",
  width: 3,
  points: [10, 10, 0.5, 40, 40, 0.5],
  bbox: [10, 10, 40, 40],
  createdAt: 1,
};

function makeOcrResponse(text: string): HandwritingOcrResponse {
  return {
    text,
    rawText: text,
    candidates: [text],
    confidence: 0.95,
    latencyMs: 32,
    engine: "vision",
  };
}

describe("useSpellingOcr", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("debounces auto-OCR after strokes, pauses countdown on pen-down, and auto-submits exact match", async () => {
    const recognize = vi.fn(async () => makeOcrResponse("approach"));
    const onAutoSubmit = vi.fn();
    const onAutoRewriteComplete = vi.fn();

    const { result } = renderHook(() =>
      useSpellingOcr({
        getStrokes: () => [SAMPLE_STROKE],
        targetAnswer: "approach",
        isRewritePhase: false,
        canAutoSubmit: true,
        onAutoSubmit,
        onAutoRewriteComplete,
        renderPng: () => "data:image/png;base64,AAA",
        recognize,
      }),
    );

    act(() => {
      result.current.handleStrokesChange(1);
    });
    expect(result.current.pendingCountdown).toBe(true);

    // Touching down again cancels the pending countdown
    act(() => {
      vi.advanceTimersByTime(400);
      result.current.pauseCountdown();
    });
    expect(result.current.pendingCountdown).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(recognize).not.toHaveBeenCalled();

    // New stroke schedules OCR and auto-submits when recognized text matches targetAnswer
    act(() => {
      result.current.handleStrokesChange(2);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(900);
    });

    expect(recognize).toHaveBeenCalledTimes(1);
    expect(result.current.recognizedText).toBe("approach");
    expect(onAutoSubmit).toHaveBeenCalledWith("approach");
    expect(onAutoRewriteComplete).not.toHaveBeenCalled();
  });

  it("coalesces in-flight OCR when submitting early and completes rewrite on exact match", async () => {
    let resolveRecognize!: (value: HandwritingOcrResponse) => void;
    const recognize = vi.fn(
      () =>
        new Promise<HandwritingOcrResponse>((resolve) => {
          resolveRecognize = resolve;
        }),
    );
    const onAutoRewriteComplete = vi.fn();

    const onAutoSubmit = vi.fn();
    const { result, rerender } = renderHook(
      (isRewritePhase) =>
        useSpellingOcr({
          getStrokes: () => [SAMPLE_STROKE],
          targetAnswer: "resilient",
          isRewritePhase,
          canAutoSubmit: !isRewritePhase,
          onAutoSubmit,
          onAutoRewriteComplete,
          renderPng: () => "data:image/png;base64,BBB",
          recognize,
        }),
      { initialProps: false },
    );

    act(() => {
      result.current.handleStrokesChange(1);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(900);
    });
    expect(recognize).toHaveBeenCalledTimes(1);
    expect(result.current.loading).toBe(true);

    // Reuse the pending request, but apply the current task's rewrite rules.
    rerender(true);
    const pendingSubmit = result.current.resolveAnswerForSubmit(true);
    await act(async () => {
      resolveRecognize(makeOcrResponse("resilient"));
      await Promise.resolve();
    });
    expect(await pendingSubmit).toBe("resilient");
    expect(recognize).toHaveBeenCalledTimes(1);
    expect(onAutoSubmit).not.toHaveBeenCalled();
    expect(onAutoRewriteComplete).toHaveBeenCalledTimes(1);
  });

  it("falls back to self-grade on OCR failure and discards stale results after reset", async () => {
    let resolveStale!: (value: HandwritingOcrResponse) => void;
    const recognize = vi
      .fn<() => Promise<HandwritingOcrResponse>>()
      .mockRejectedValueOnce(new Error("识别服务离线"))
      .mockImplementationOnce(
        () =>
          new Promise<HandwritingOcrResponse>((resolve) => {
            resolveStale = resolve;
          }),
      );

    const { result } = renderHook(() =>
      useSpellingOcr({
        getStrokes: () => [SAMPLE_STROKE],
        targetAnswer: "apple",
        isRewritePhase: false,
        canAutoSubmit: true,
        onAutoSubmit: vi.fn(),
        onAutoRewriteComplete: vi.fn(),
        renderPng: () => "data:image/png;base64,CCC",
        recognize,
      }),
    );

    act(() => {
      result.current.handleStrokesChange(1);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(900);
    });
    expect(result.current.error).toBe("识别服务离线");
    expect(result.current.showSelfGrade).toBe(true);

    // Start second OCR, reset before it resolves -> stale response is ignored
    act(() => {
      result.current.handleStrokesChange(2);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(900);
    });
    const pendingSubmit = result.current.resolveAnswerForSubmit(true);
    act(() => {
      result.current.reset();
    });
    expect(result.current.loading).toBe(false);
    await act(async () => {
      resolveStale(makeOcrResponse("apple"));
      await Promise.resolve();
    });
    expect(await pendingSubmit).toBe("");
    expect(recognize).toHaveBeenCalledTimes(2);
    expect(result.current.recognizedText).toBe("");
    expect(result.current.result).toBeNull();
  });
});
