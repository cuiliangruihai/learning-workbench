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

/**
 * Deep module encapsulating the handwriting OCR pipeline for English spelling:
 * - idle debounce countdown after pen-up (pausing cleanly if the user starts another stroke)
 * - stroke epoch guard + AbortController cancellation for stale async responses
 * - in-flight request coalescing when the learner submits while OCR is still running
 * - automatic submission / rewrite completion on exact match, and self-grade fallback on error
 */
export function useSpellingOcr({
  getStrokes,
  targetAnswer,
  isRewritePhase,
  canAutoSubmit,
  onAutoSubmit,
  onAutoRewriteComplete,
  idleMs = AUTO_OCR_IDLE_MS,
  renderPng = renderStrokesToOcrPng,
  recognize = recognizeHandwritingPng,
}: UseSpellingOcrOptions): SpellingOcrController {
  const [pendingCountdown, setPendingCountdown] = useState(false);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<HandwritingOcrResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [recognizedText, setRecognizedText] = useState("");
  const [editing, setEditing] = useState(false);
  const [showSelfGrade, setShowSelfGrade] = useState(false);

  const timerRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const promiseRef = useRef<Promise<HandwritingOcrResponse | null> | null>(null);
  const strokeEpochRef = useRef(0);

  const getStrokesRef = useRef(getStrokes);
  getStrokesRef.current = getStrokes;
  const targetAnswerRef = useRef(targetAnswer);
  targetAnswerRef.current = targetAnswer;
  const isRewritePhaseRef = useRef(isRewritePhase);
  isRewritePhaseRef.current = isRewritePhase;
  const canAutoSubmitRef = useRef(canAutoSubmit);
  canAutoSubmitRef.current = canAutoSubmit;
  const onAutoSubmitRef = useRef(onAutoSubmit);
  onAutoSubmitRef.current = onAutoSubmit;
  const onAutoRewriteCompleteRef = useRef(onAutoRewriteComplete);
  onAutoRewriteCompleteRef.current = onAutoRewriteComplete;
  const renderPngRef = useRef(renderPng);
  renderPngRef.current = renderPng;
  const recognizeRef = useRef(recognize);
  recognizeRef.current = recognize;

  const pauseCountdown = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
      setPendingCountdown(false);
    }
  }, []);

  const cancel = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setPendingCountdown(false);
    abortRef.current?.abort();
    abortRef.current = null;
  }, []);

  const reset = useCallback(() => {
    cancel();
    strokeEpochRef.current += 1;
    setResult(null);
    setError(null);
    setRecognizedText("");
    setEditing(false);
    setShowSelfGrade(false);
  }, [cancel]);

  useEffect(() => () => cancel(), [cancel]);

  const runNow = useCallback(
    async (options?: { autoSubmit?: boolean }): Promise<HandwritingOcrResponse | null> => {
      const strokes = getStrokesRef.current();
      if (strokes.length === 0) return null;

      cancel();
      const epoch = strokeEpochRef.current;
      const png = renderPngRef.current(strokes);
      if (!png) return null;

      const controller = new AbortController();
      abortRef.current = controller;
      setLoading(true);
      setError(null);

      let request: Promise<HandwritingOcrResponse | null> | null = null;
      request = (async () => {
        try {
          const response = await recognizeRef.current(png, controller.signal);
          if (epoch !== strokeEpochRef.current) return null;
          setResult(response);
          setRecognizedText(response.text);
          setEditing(false);

          const isExactMatch = Boolean(
            response.text &&
            normalizeSpellingCompare(response.text) ===
              normalizeSpellingCompare(targetAnswerRef.current),
          );
          if (isExactMatch) {
            if (isRewritePhaseRef.current) {
              onAutoRewriteCompleteRef.current();
            } else if (options?.autoSubmit && canAutoSubmitRef.current) {
              onAutoSubmitRef.current(response.text);
            }
          }
          return response;
        } catch (err) {
          if (controller.signal.aborted || epoch !== strokeEpochRef.current) return null;
          setError(err instanceof Error ? err.message : "识别失败");
          setShowSelfGrade(true);
          return null;
        } finally {
          if (abortRef.current === controller) abortRef.current = null;
          if (promiseRef.current === request) promiseRef.current = null;
          if (epoch === strokeEpochRef.current) setLoading(false);
        }
      })();

      promiseRef.current = request;
      return request;
    },
    [cancel],
  );

  const handleStrokesChange = useCallback(
    (strokeCount: number) => {
      strokeEpochRef.current += 1;
      if (strokeCount === 0) {
        cancel();
        setResult(null);
        setError(null);
        setRecognizedText("");
        setEditing(false);
        return;
      }
      cancel();
      setPendingCountdown(true);
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        setPendingCountdown(false);
        void runNow({ autoSubmit: true });
      }, idleMs);
    },
    [cancel, idleMs, runNow],
  );

  const resolveAnswerForSubmit = useCallback(
    async (hasStrokes: boolean): Promise<string> => {
      let finalText = recognizedText.trim();
      if (!finalText && promiseRef.current) {
        const pending = await promiseRef.current;
        finalText = pending?.text?.trim() ?? "";
      }
      if (!finalText && hasStrokes) {
        const fresh = await runNow({ autoSubmit: false });
        finalText = fresh?.text?.trim() ?? "";
      }
      return finalText;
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
