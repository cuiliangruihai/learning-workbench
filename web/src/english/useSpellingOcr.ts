import { useCallback, useEffect, useRef, useState } from "react";
import type { InkStroke } from "@workbench/ink-kit";
import {
  normalizeSpellingCompare,
  recognizeHandwritingPng,
  renderStrokesToOcrPng,
  type HandwritingOcrResponse,
} from "./ocrClient";

const AUTO_OCR_IDLE_MS = 850;

export interface UseSpellingOcrOptions {
  getStrokes: () => readonly InkStroke[];
  targetAnswer: string;
  isRewritePhase: boolean;
  canAutoSubmit: boolean;
  onAutoSubmit: (userAnswer: string) => void;
  onAutoRewriteComplete: () => void;
  idleMs?: number;
  renderPng?: (strokes: readonly InkStroke[]) => string | null;
  recognize?: (pngBase64: string, signal?: AbortSignal) => Promise<HandwritingOcrResponse>;
}

export interface SpellingOcrController {
  pendingCountdown: boolean;
  loading: boolean;
  result: HandwritingOcrResponse | null;
  error: string | null;
  recognizedText: string;
  editing: boolean;
  showSelfGrade: boolean;
  setRecognizedText: (next: string) => void;
  setEditing: (next: boolean) => void;
  setShowSelfGrade: (next: boolean) => void;
  handleStrokesChange: (strokeCount: number) => void;
  pauseCountdown: () => void;
  cancel: () => void;
  reset: () => void;
  resolveAnswerForSubmit: (hasStrokes: boolean) => Promise<string>;
}

export function useSpellingOcr(options: UseSpellingOcrOptions): SpellingOcrController {
  const { idleMs = AUTO_OCR_IDLE_MS } = options;
  // InkEngine keeps the same listeners while the task and its callbacks change.
  const latest = useRef(options);
  latest.current = options;

  const [pendingCountdown, setPendingCountdown] = useState(false);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<HandwritingOcrResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [recognizedText, setRecognizedText] = useState("");
  const [editing, setEditing] = useState(false);
  const [showSelfGrade, setShowSelfGrade] = useState(false);

  const timerRef = useRef<number | null>(null);
  const inFlight = useRef<{
    controller: AbortController;
    text: Promise<string>;
  } | null>(null);

  const pauseCountdown = useCallback(() => {
    if (timerRef.current === null) return;
    window.clearTimeout(timerRef.current);
    timerRef.current = null;
    setPendingCountdown(false);
  }, []);

  const cancel = useCallback(() => {
    pauseCountdown();
    inFlight.current?.controller.abort();
    inFlight.current = null;
    setLoading(false);
  }, [pauseCountdown]);

  const clearResult = useCallback(() => {
    setResult(null);
    setError(null);
    setRecognizedText("");
    setEditing(false);
  }, []);

  const reset = useCallback(() => {
    cancel();
    clearResult();
    setShowSelfGrade(false);
  }, [cancel, clearResult]);

  useEffect(() => cancel, [cancel]);

  const recognizeText = useCallback(
    async (png: string, signal: AbortSignal, autoSubmit: boolean) => {
      const { recognize = recognizeHandwritingPng } = latest.current;
      try {
        const response = await recognize(png, signal);
        if (signal.aborted) return "";
        setResult(response);
        setRecognizedText(response.text);
        setEditing(false);

        const task = latest.current;
        if (
          response.text &&
          normalizeSpellingCompare(response.text) === normalizeSpellingCompare(task.targetAnswer)
        ) {
          if (task.isRewritePhase) task.onAutoRewriteComplete();
          else if (autoSubmit && task.canAutoSubmit) task.onAutoSubmit(response.text);
        }
        return response.text.trim();
      } catch (error) {
        if (signal.aborted) return "";
        const msg =
          error instanceof Error &&
          /[\u4e00-\u9fff]/.test(error.message) &&
          !/^手写识别失败\s*\(\d+\)$/.test(error.message)
            ? error.message
            : "无法识别笔迹，重画或切到键盘。";
        if (msg === "无法识别笔迹，重画或切到键盘。") {
          console.warn("[English OCR]", error);
        }
        setError(msg);
        setShowSelfGrade(true);
        return "";
      }
    },
    [],
  );

  const runNow = useCallback(
    async ({ autoSubmit }: { autoSubmit: boolean }) => {
      cancel();
      const { getStrokes, renderPng = renderStrokesToOcrPng } = latest.current;
      const strokes = getStrokes();
      if (!strokes.length) return "";
      const png = renderPng(strokes);
      if (!png) return "";

      setLoading(true);
      setError(null);
      const controller = new AbortController();
      const text = recognizeText(png, controller.signal, autoSubmit);
      inFlight.current = { controller, text };
      try {
        return await text;
      } finally {
        if (!controller.signal.aborted) {
          inFlight.current = null;
          setLoading(false);
        }
      }
    },
    [cancel, recognizeText],
  );

  const handleStrokesChange = useCallback(
    (strokeCount: number) => {
      cancel();
      if (strokeCount === 0) {
        clearResult();
        return;
      }
      setPendingCountdown(true);
      timerRef.current = window.setTimeout(() => {
        void runNow({ autoSubmit: true });
      }, idleMs);
    },
    [cancel, clearResult, idleMs, runNow],
  );

  const resolveAnswerForSubmit = useCallback(
    async (hasStrokes: boolean): Promise<string> => {
      const draft = recognizedText.trim();
      if (draft) return draft;
      const pending = inFlight.current;
      if (pending) {
        const text = await pending.text;
        if (pending.controller.signal.aborted) return "";
        if (text) return text;
      }
      return hasStrokes ? runNow({ autoSubmit: false }) : "";
    },
    [recognizedText, runNow],
  );

  return {
    pendingCountdown,
    loading,
    result,
    error,
    recognizedText,
    editing,
    showSelfGrade,
    setRecognizedText,
    setEditing,
    setShowSelfGrade,
    handleStrokesChange,
    pauseCountdown,
    cancel,
    reset,
    resolveAnswerForSubmit,
  };
}
