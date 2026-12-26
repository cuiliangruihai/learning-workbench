import React, { useCallback, useEffect, useRef, useState } from "react";
import { PenLine, RotateCcw, Trash2 } from "lucide-react";
import type { WorkbenchBackend } from "@/contracts/ipc";
import "./review.css";

export interface ReviewScratchpadProps {
  backend: WorkbenchBackend;
  onDraftChange?: (text: string) => void;
  compact?: boolean;
  /** Optional override for debounced auto-save interval (defaults to 450ms). */
  debounceMs?: number;
  /** Optional override for inline undo-clear window (defaults to 5000ms). */
  undoWindowMs?: number;
}

type ScratchStatus = "loading" | "saved" | "saving" | "load-error" | "save-error";

const DEFAULT_DEBOUNCE_MS = 450;
const DEFAULT_UNDO_WINDOW_MS = 5000;

export const ReviewScratchpad: React.FC<ReviewScratchpadProps> = ({
  backend,
  onDraftChange,
  compact = false,
  debounceMs = DEFAULT_DEBOUNCE_MS,
  undoWindowMs = DEFAULT_UNDO_WINDOW_MS,
}) => {
  const [text, setText] = useState<string>("");
  const [status, setStatus] = useState<ScratchStatus>("loading");
  const [errorDetail, setErrorDetail] = useState<string | null>(null);
  const [undoSnapshot, setUndoSnapshot] = useState<string | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const loadedRef = useRef<boolean>(false);
  const mountedRef = useRef<boolean>(true);
  const savedTextRef = useRef<string | undefined>(undefined);
  const latestTextRef = useRef<string>("");
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveChainRef = useRef<Promise<void>>(Promise.resolve());
  const onDraftChangeRef = useRef(onDraftChange);
  onDraftChangeRef.current = onDraftChange;

  const clearSaveTimer = useCallback(() => {
    if (saveTimerRef.current !== null) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
  }, []);

  const clearUndoTimer = useCallback(() => {
    if (undoTimerRef.current !== null) {
      clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
  }, []);

  const flushSave = useCallback(
    (explicitText?: string) => {
      clearSaveTimer();
      if (!loadedRef.current) return saveChainRef.current;

      const targetText = explicitText ?? latestTextRef.current;
      saveChainRef.current = saveChainRef.current
        .then(async () => {
          if (targetText === savedTextRef.current) {
            if (mountedRef.current) setStatus("saved");
            return;
          }
          if (mountedRef.current) setStatus("saving");
          if (backend.writeReviewScratch) {
            await backend.writeReviewScratch(targetText);
          }
          savedTextRef.current = targetText;
          if (mountedRef.current && latestTextRef.current === targetText) {
            setStatus("saved");
          }
        })
        .catch(() => {
          if (mountedRef.current) {
            setStatus("save-error");
          }
        });

      return saveChainRef.current;
    },
    [backend, clearSaveTimer],
  );

  const loadContent = useCallback(async () => {
    clearSaveTimer();
    clearUndoTimer();
    loadedRef.current = false;
    savedTextRef.current = undefined;
    setUndoSnapshot(null);
    setErrorDetail(null);
    setStatus("loading");

    try {
      const content = backend.readReviewScratch ? await backend.readReviewScratch() : "";
      if (!mountedRef.current) return;
      loadedRef.current = true;
      savedTextRef.current = content;
      latestTextRef.current = content;
      setText(content);
      setStatus("saved");
      onDraftChangeRef.current?.(content);
    } catch (err) {
      if (!mountedRef.current) return;
      loadedRef.current = false;
      setErrorDetail(err instanceof Error ? err.message : "无法读取复习草稿");
      setStatus("load-error");
    }
  }, [backend, clearSaveTimer, clearUndoTimer]);

  useEffect(() => {
    mountedRef.current = true;
    void loadContent();
    return () => {
      mountedRef.current = false;
      clearSaveTimer();
      clearUndoTimer();
      if (loadedRef.current && latestTextRef.current !== savedTextRef.current) {
        void backend.writeReviewScratch?.(latestTextRef.current).catch(() => {});
      }
    };
  }, [backend, clearSaveTimer, clearUndoTimer, loadContent]);

  const handleChange = useCallback(
    (event: React.ChangeEvent<HTMLTextAreaElement>) => {
      if (!loadedRef.current) return;
      const next = event.target.value;
      latestTextRef.current = next;
      setText(next);
      onDraftChangeRef.current?.(next);

      if (undoSnapshot !== null) {
        clearUndoTimer();
        setUndoSnapshot(null);
      }

      setStatus("saving");
      clearSaveTimer();
      saveTimerRef.current = setTimeout(() => {
        saveTimerRef.current = null;
        void flushSave(next);
      }, debounceMs);
    },
    [clearSaveTimer, clearUndoTimer, debounceMs, flushSave, undoSnapshot],
  );

  const handleBlur = useCallback(() => {
    if (!loadedRef.current) return;
    void flushSave();
  }, [flushSave]);

  const handleClear = useCallback(() => {
    if (!loadedRef.current || !latestTextRef.current.length) return;
    const previous = latestTextRef.current;
    latestTextRef.current = "";
    setText("");
    onDraftChangeRef.current?.("");
    setUndoSnapshot(previous);

    clearUndoTimer();
    undoTimerRef.current = setTimeout(() => {
      undoTimerRef.current = null;
      if (mountedRef.current) setUndoSnapshot(null);
    }, undoWindowMs);

    void flushSave("");
    textareaRef.current?.focus({ preventScroll: true });
  }, [clearUndoTimer, flushSave, undoWindowMs]);

  const handleUndoClear = useCallback(() => {
    if (!loadedRef.current || undoSnapshot === null) return;
    const restored = undoSnapshot;
    clearUndoTimer();
    setUndoSnapshot(null);
    latestTextRef.current = restored;
    setText(restored);
    onDraftChangeRef.current?.(restored);
    void flushSave(restored);
    textareaRef.current?.focus({ preventScroll: true });
  }, [clearUndoTimer, flushSave, undoSnapshot]);

  const statusLabel =
    status === "loading"
      ? "读取中…"
      : status === "saving"
        ? "保存中…"
        : status === "load-error"
          ? "读取失败"
          : status === "save-error"
            ? "保存失败"
            : "已保存";

  const statusClass =
    status === "saving"
      ? "mw-scratchpad-status is-saving"
      : status === "loading"
        ? "mw-scratchpad-status is-loading"
        : status === "load-error" || status === "save-error"
          ? "mw-scratchpad-status is-error"
          : "mw-scratchpad-status is-saved";

  return (
    <section
      className={`mw-review-scratchpad${compact ? " is-compact" : ""}`}
      aria-label="复习草稿"
      data-testid="review-scratchpad"
    >
      <header className="mw-scratchpad-header">
        <div className="mw-scratchpad-title-group">
          <PenLine size={14} aria-hidden="true" />
          <span className="mw-scratchpad-title">复习草稿</span>
          <span
            className={statusClass}
            role="status"
            aria-live="polite"
            data-testid="review-scratchpad-status"
          >
            {statusLabel}
          </span>
        </div>

        <div className="mw-scratchpad-actions">
          {undoSnapshot !== null && (
            <button type="button" className="mw-scratchpad-btn is-undo" onClick={handleUndoClear}>
              <RotateCcw size={12} aria-hidden="true" />
              撤销清空
            </button>
          )}
          <button
            type="button"
            className="mw-scratchpad-btn"
            aria-label="清空"
            title="清空复习草稿"
            disabled={status === "loading" || status === "load-error" || text.length === 0}
            onClick={handleClear}
          >
            <Trash2 size={12} aria-hidden="true" />
            清空
          </button>
        </div>
      </header>

      {status === "load-error" ? (
        <div className="mw-scratchpad-error-box" role="alert">
          <p>{errorDetail ? `读取失败：${errorDetail}` : "复习草稿读取失败"}</p>
          <button type="button" className="mw-scratchpad-btn" onClick={() => void loadContent()}>
            重试
          </button>
        </div>
      ) : (
        <textarea
          ref={textareaRef}
          className="mw-scratchpad-textarea"
          aria-label="复习草稿"
          placeholder="复习草稿（写推导、积分限或回忆要点，自动保存）"
          spellCheck={false}
          readOnly={status === "loading"}
          value={text}
          onChange={handleChange}
          onBlur={handleBlur}
        />
      )}
    </section>
  );
};
