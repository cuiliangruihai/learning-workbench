import React, { useCallback, useEffect, useRef, useState } from "react";
import { Check, Pencil } from "lucide-react";
import {
  createEmptyInkDocument,
  InkEngine,
  type InkDocumentV1,
  type InkEngineState,
} from "@workbench/ink-kit";
import {
  resolveDocumentTheme,
  subscribeDocumentTheme,
  useBarrelRadialMenu,
  useTabletAreaLock,
} from "@/tablet";
import { diffSpelling, normalizeSpellingCompare } from "./ocrClient";
import {
  SpellingRadialMenu,
  SPELLING_RADIAL_OUTER_RADIUS,
  spellingSectorFromDelta,
  type SpellingRadialActionId,
  type SpellingRadialSector,
} from "./SpellingRadialMenu";
import { useSpellingOcr } from "./useSpellingOcr";
import type { EnglishPracticeTask } from "./types";

export type SpellingInputMode = "tablet" | "keyboard";

export interface SpellingSubmission {
  userAnswer: string;
  isCorrect: boolean;
  via: "ocr" | "keyboard" | "self-grade" | "skip";
  selfRating?: "success" | "failed";
}

export interface TabletSpellingPadProps {
  task: EnglishPracticeTask;
  inputMode?: SpellingInputMode;
  submitted: SpellingSubmission | null;
  submitting: boolean;
  rewriteCompleted: boolean;
  onSubmit: (submission: {
    userAnswer: string;
    via: SpellingSubmission["via"];
    selfRating?: "success" | "failed";
  }) => void;
  onRewriteComplete: () => void;
  onContinue?: () => void;
  onPlayAudio?: () => void;
}

function splitCloze(sentence: string | null | undefined, target: string) {
  const clean = (sentence ?? "").trim();
  const word = target.trim();
  if (!clean || !word) return null;
  const idx = clean.toLowerCase().indexOf(word.toLowerCase());
  if (idx < 0) return null;
  return {
    before: clean.slice(0, idx),
    after: clean.slice(idx + word.length),
  };
}

export const TabletSpellingPad: React.FC<TabletSpellingPadProps> = ({
  task,
  inputMode = "tablet",
  submitted,
  submitting,
  rewriteCompleted,
  onSubmit,
  onRewriteComplete,
  onContinue,
  onPlayAudio,
}) => {
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<InkEngine | null>(null);
  const keyboardInputRef = useRef<HTMLInputElement | null>(null);
  const editInputRef = useRef<HTMLInputElement | null>(null);

  const [engineState, setEngineState] = useState<InkEngineState | null>(null);
  const [keyboardText, setKeyboardText] = useState("");
  const [showGhostHint, setShowGhostHint] = useState(false);
  const [otdAutoLock, setOtdAutoLock] = useState(true);

  const isRewritePhase = Boolean(submitted && !submitted.isCorrect && !rewriteCompleted);
  const isLockedReadOnly = Boolean(submitted && (submitted.isCorrect || rewriteCompleted));
  const isLockedReadOnlyRef = useRef(isLockedReadOnly);
  isLockedReadOnlyRef.current = isLockedReadOnly;

  const ocr = useSpellingOcr({
    getStrokes: () => engineRef.current?.getDocument().pages[0]?.strokes ?? [],
    targetAnswer: task.correct_answer,
    isRewritePhase,
    canAutoSubmit: !submitted && !submitting,
    onAutoSubmit: (userAnswer) => onSubmit({ userAnswer, via: "ocr" }),
    onAutoRewriteComplete: onRewriteComplete,
  });
  const {
    cancel: cancelOcr,
    handleStrokesChange,
    pauseCountdown,
    reset: resetOcr,
    resolveAnswerForSubmit,
  } = ocr;

  const clearCanvas = useCallback(() => {
    resetOcr();
    engineRef.current?.loadDocument(createEmptyInkDocument("blank", { width: 960, height: 220 }));
  }, [resetOcr]);

  const tablet = useTabletAreaLock({
    targetRef: sheetRef,
    enabled: otdAutoLock && inputMode === "tablet",
    autoLockDesired: otdAutoLock && inputMode === "tablet",
    observeViewportOrigin: otdAutoLock && inputMode === "tablet",
    rotation: 0,
    lockAspectRatio: true,
    trackScroll: true,
    syncKey: `${task.id}|${submitted ? `${submitted.via}:${submitted.isCorrect}` : "open"}|${isRewritePhase}`,
    syncKeyDelayMs: 80,
    clientIdPrefix: "eng-spell",
    defaultErrorMessage: "数位板锁定失败",
    onLockError: () => setOtdAutoLock(false),
  });

  const hasStrokes = (engineState?.totalStrokes ?? 0) > 0;
  const activeDraft = inputMode === "tablet" ? ocr.recognizedText : keyboardText;
  const cloze = splitCloze(task.example_sentence, task.correct_answer);
  const promptText = cloze && task.example_translation ? task.example_translation : task.prompt;

  const handleSubmitAttempt = useCallback(async () => {
    if (isLockedReadOnly || submitting) return;
    if (inputMode === "keyboard") {
      const clean = keyboardText.trim();
      if (!clean) return;
      const matches =
        normalizeSpellingCompare(clean) === normalizeSpellingCompare(task.correct_answer);
      if (isRewritePhase) {
        if (matches) onRewriteComplete();
        return;
      }
      onSubmit({ userAnswer: clean, via: "keyboard" });
      return;
    }

    const finalText = await resolveAnswerForSubmit(hasStrokes);
    if (!finalText) return;
    const matches =
      normalizeSpellingCompare(finalText) === normalizeSpellingCompare(task.correct_answer);
    if (isRewritePhase) {
      if (matches) onRewriteComplete();
      return;
    }
    onSubmit({ userAnswer: finalText, via: "ocr" });
  }, [
    hasStrokes,
    inputMode,
    isLockedReadOnly,
    isRewritePhase,
    keyboardText,
    onRewriteComplete,
    onSubmit,
    resolveAnswerForSubmit,
    submitting,
    task.correct_answer,
  ]);

  const handleSkipUnknown = useCallback(() => {
    if (submitted || submitting) return;
    cancelOcr();
    onSubmit({ userAnswer: "", via: "skip" });
  }, [cancelOcr, onSubmit, submitted, submitting]);

  const radialSectors: readonly [
    SpellingRadialSector,
    SpellingRadialSector,
    SpellingRadialSector,
    SpellingRadialSector,
  ] = [
    isLockedReadOnly
      ? {
          id: "next",
          label: "下一题",
          angleDeg: -90,
          tone: "accent",
          disabled: !onContinue,
        }
      : {
          id: "submit",
          label: isRewritePhase ? "确认重写" : "提交",
          angleDeg: -90,
          tone: "accent",
          disabled: submitting || (!hasStrokes && !ocr.recognizedText.trim()),
        },
    {
      id: "clear",
      label: "清空",
      angleDeg: 0,
      disabled: !hasStrokes || isLockedReadOnly,
    },
    isLockedReadOnly
      ? {
          id: "audio",
          label: "发音",
          angleDeg: 90,
          disabled: !onPlayAudio,
        }
      : isRewritePhase
        ? {
            id: "ghost",
            label: "临摹",
            angleDeg: 90,
          }
        : {
            id: "skip",
            label: "不会",
            angleDeg: 90,
            disabled: submitting,
          },
    {
      id: "undo",
      label: "撤销",
      angleDeg: 180,
      disabled: !engineState?.canUndo || isLockedReadOnly,
    },
  ];

  const {
    radialMenu,
    handleSecondaryBarrel,
    setHoveredIndex: setRadialHoveredIndex,
    close: closeRadialMenu,
  } = useBarrelRadialMenu({
    containerRef: sheetRef,
    outerRadius: SPELLING_RADIAL_OUTER_RADIUS,
    edgePadding: 4,
    fallbackSize: { width: 600, height: 212 },
    sectorFromDelta: spellingSectorFromDelta,
    onPickSector: (idx) => {
      const sector = radialSectors[idx];
      if (sector && !sector.disabled) executeRadialAction(sector.id);
    },
  });

  const executeRadialAction = useCallback(
    (actionId: SpellingRadialActionId) => {
      closeRadialMenu();
      switch (actionId) {
        case "submit":
          void handleSubmitAttempt();
          break;
        case "next":
          onContinue?.();
          break;
        case "clear":
          clearCanvas();
          break;
        case "skip":
          handleSkipUnknown();
          break;
        case "ghost":
          setShowGhostHint((prev) => !prev);
          break;
        case "audio":
          onPlayAudio?.();
          break;
        case "undo":
          engineRef.current?.undo();
          break;
      }
    },
    [clearCanvas, closeRadialMenu, handleSkipUnknown, handleSubmitAttempt, onContinue, onPlayAudio],
  );

  useEffect(() => {
    if (inputMode !== "tablet") return;
    const stageEl = stageRef.current;
    if (!stageEl) return;

    const engine = new InkEngine(stageEl, {
      theme: resolveDocumentTheme(),
      defaultPaper: "blank",
      penOnlyMode: "auto",
      barrelAction: "eraser",
      stabilizer: "smooth",
      canvasLocked: true,
      singlePage: true,
      fitToPage: false,
      fullBleed: true,
      pageWidth: 960,
      pageHeight: 220,
      initialPenWidth: 3.4,
      onStateChange: (next) => setEngineState(next),
      onSecondaryBarrel: handleSecondaryBarrel,
      onDocumentChange: (doc: InkDocumentV1) => {
        if (isLockedReadOnlyRef.current) return;
        handleStrokesChange(doc.pages[0]?.strokes.length ?? 0);
      },
    });

    engineRef.current = engine;
    setEngineState(engine.getState());
    const unsubTheme = subscribeDocumentTheme((nextTheme) => engine.setTheme(nextTheme));

    const onPointerDown = (e: PointerEvent) => {
      const isSecondaryBarrel = (e.buttons & 4) !== 0 || e.button === 1;
      if (isLockedReadOnlyRef.current && !isSecondaryBarrel) {
        e.stopImmediatePropagation();
        e.preventDefault();
        return;
      }
      if (!isSecondaryBarrel) {
        pauseCountdown();
      }
    };
    stageEl.addEventListener("pointerdown", onPointerDown, true);

    return () => {
      stageEl.removeEventListener("pointerdown", onPointerDown, true);
      unsubTheme();
      cancelOcr();
      closeRadialMenu();
      engine.destroy();
      engineRef.current = null;
    };
  }, [
    cancelOcr,
    closeRadialMenu,
    handleSecondaryBarrel,
    handleStrokesChange,
    inputMode,
    pauseCountdown,
  ]);

  useEffect(() => {
    clearCanvas();
    setKeyboardText("");
    setShowGhostHint(false);
    closeRadialMenu();
  }, [task.id, clearCanvas, closeRadialMenu]);

  useEffect(() => {
    if (!isRewritePhase) return;
    clearCanvas();
    setKeyboardText("");
  }, [isRewritePhase, clearCanvas]);

  useEffect(() => {
    if (!isRewritePhase) {
      setShowGhostHint(false);
      return;
    }
    const onDown = (e: KeyboardEvent) => {
      if (e.key === "Tab") {
        e.preventDefault();
        setShowGhostHint(true);
      }
    };
    const onUp = (e: KeyboardEvent) => {
      if (e.key === "Tab") {
        e.preventDefault();
        setShowGhostHint(false);
      }
    };
    window.addEventListener("keydown", onDown, true);
    window.addEventListener("keyup", onUp, true);
    return () => {
      window.removeEventListener("keydown", onDown, true);
      window.removeEventListener("keyup", onUp, true);
    };
  }, [isRewritePhase]);

  useEffect(() => {
    if (inputMode === "keyboard" && !isLockedReadOnly) {
      window.setTimeout(() => keyboardInputRef.current?.focus(), 0);
    }
  }, [inputMode, task.id, isRewritePhase, isLockedReadOnly]);

  useEffect(() => {
    if (ocr.editing) window.setTimeout(() => editInputRef.current?.focus(), 0);
  }, [ocr.editing]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      const key = e.key.toLowerCase();
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && key === "z") {
        if (inputMode === "tablet" && !isLockedReadOnly) {
          e.preventDefault();
          engineRef.current?.undo();
        }
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (key === "l" && tablet.available && inputMode === "tablet") {
        e.preventDefault();
        setOtdAutoLock((prev) => !prev);
      } else if (key === "e" && inputMode === "tablet" && !isLockedReadOnly) {
        e.preventDefault();
        const eng = engineRef.current;
        if (!eng) return;
        eng.setTool(eng.getState().tool.startsWith("eraser") ? "pen" : "eraser-stroke");
      } else if (key === "c" && inputMode === "tablet" && !isLockedReadOnly) {
        e.preventDefault();
        clearCanvas();
      } else if (
        e.key === "Enter" &&
        inputMode === "tablet" &&
        !isLockedReadOnly &&
        !submitting &&
        (hasStrokes || ocr.recognizedText.trim())
      ) {
        e.preventDefault();
        void handleSubmitAttempt();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    clearCanvas,
    handleSubmitAttempt,
    hasStrokes,
    inputMode,
    isLockedReadOnly,
    ocr.recognizedText,
    submitting,
    tablet.available,
  ]);

  const hasTabletOcrFoot = Boolean(
    inputMode === "tablet" &&
    !isLockedReadOnly &&
    (ocr.loading ||
      ocr.error ||
      ocr.editing ||
      ocr.recognizedText ||
      (hasStrokes && (ocr.pendingCountdown || Boolean(ocr.result && !ocr.result.text)))),
  );
  const showPadFoot = !isLockedReadOnly && (inputMode === "keyboard" || hasTabletOcrFoot);

  const diffTokens =
    submitted && !submitted.isCorrect && submitted.userAnswer
      ? diffSpelling(submitted.userAnswer, task.correct_answer)
      : null;

  return (
    <div className="eng-spelling-stage" data-testid="eng-tablet-spelling-pad">
      <div className="eng-spelling-prompt">
        <h1>{promptText}</h1>
        {cloze && (
          <p className="eng-cloze-line">
            <span>{cloze.before}</span>
            <span
              className={`eng-cloze-blank ${
                submitted
                  ? submitted.isCorrect || rewriteCompleted
                    ? "is-correct"
                    : "is-wrong"
                  : activeDraft
                    ? "has-draft"
                    : ""
              }`}
            >
              {submitted && (submitted.isCorrect || rewriteCompleted)
                ? task.correct_answer
                : activeDraft || "\u00A0"}
            </span>
            <span>{cloze.after}</span>
          </p>
        )}
      </div>

      {submitted && !submitted.isCorrect && (
        <div className="eng-diff-inline" role="status">
          {diffTokens ? (
            <div className="eng-diff-letters" aria-label={`正确拼写 ${task.correct_answer}`}>
              {diffTokens.map((tok, i) => (
                <span key={i} className={`eng-diff-char is-${tok.kind}`}>
                  {tok.char}
                </span>
              ))}
            </div>
          ) : (
            <strong className="eng-diff-target">{task.correct_answer}</strong>
          )}
          {rewriteCompleted ? (
            <span className="eng-rewrite-done">
              <Check size={13} aria-hidden="true" /> 已重写
            </span>
          ) : (
            <span className="eng-rewrite-hint">
              重写一遍 · <kbd>Tab</kbd>
            </span>
          )}
        </div>
      )}

      <div
        className={`eng-pad-frame ${tablet.locked ? "is-otd-locked" : ""} ${
          isLockedReadOnly ? "is-readonly" : ""
        }`}
        data-testid="eng-pad-frame"
        data-otd-locked={tablet.locked ? "true" : "false"}
      >
        {inputMode === "tablet" ? (
          <div ref={sheetRef} className="eng-pad-sheet" data-testid="eng-spelling-sheet">
            <div ref={stageRef} className="eng-pad-ink-stage" />

            <svg
              className="eng-guide-svg"
              viewBox="0 0 1000 220"
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              <line x1="20" y1="156" x2="980" y2="156" className="eng-guide-baseline" />
            </svg>

            {isRewritePhase && showGhostHint && (
              <div className="eng-ghost-guide" aria-hidden="true">
                {task.correct_answer}
              </div>
            )}

            {(ocr.pendingCountdown || ocr.loading) && (
              <div
                className={`eng-ocr-progress-bar ${ocr.loading ? "is-running" : "is-waiting"}`}
                aria-hidden="true"
              />
            )}

            {radialMenu && (
              <SpellingRadialMenu
                x={radialMenu.x}
                y={radialMenu.y}
                mode={radialMenu.mode}
                hoveredIndex={radialMenu.hoveredIndex}
                sectors={radialSectors}
                onHoverChange={setRadialHoveredIndex}
                onSelect={executeRadialAction}
                onClose={closeRadialMenu}
              />
            )}
          </div>
        ) : (
          <form
            className="eng-keyboard-form"
            onSubmit={(e) => {
              e.preventDefault();
              void handleSubmitAttempt();
            }}
          >
            <input
              ref={keyboardInputRef}
              type="text"
              className="eng-keyboard-input"
              value={keyboardText}
              disabled={isLockedReadOnly || submitting}
              autoCapitalize="none"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
              aria-label="拼写英文"
              placeholder={isRewritePhase ? task.correct_answer : ""}
              onChange={(e) => {
                const next = e.target.value;
                setKeyboardText(next);
                if (
                  isRewritePhase &&
                  normalizeSpellingCompare(next) === normalizeSpellingCompare(task.correct_answer)
                ) {
                  onRewriteComplete();
                }
              }}
            />
          </form>
        )}

        {inputMode === "tablet" && tablet.lockError && (
          <div className="eng-pad-alert" role="alert">
            {tablet.lockError}。按 L 重试
          </div>
        )}
        {showPadFoot && (
          <div className="eng-pad-foot">
            <div className="eng-pad-foot-left">
              {inputMode === "tablet" ? (
                ocr.loading ? (
                  <span className="eng-ocr-hint is-accent">识别中…</span>
                ) : ocr.error ? (
                  <span className="eng-ocr-hint is-error" role="alert">
                    {ocr.error}
                  </span>
                ) : ocr.editing ? (
                  <input
                    ref={editInputRef}
                    type="text"
                    className="eng-ocr-edit-input"
                    value={ocr.recognizedText}
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    onChange={(e) => ocr.setRecognizedText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        ocr.setEditing(false);
                        void handleSubmitAttempt();
                      } else if (e.key === "Escape") {
                        ocr.setEditing(false);
                      }
                    }}
                  />
                ) : ocr.recognizedText ? (
                  <div className="eng-ocr-result-group">
                    <strong className="eng-ocr-word" data-testid="eng-ocr-recognized-word">
                      {ocr.recognizedText}
                    </strong>
                    <button
                      type="button"
                      className="eng-icon-ghost"
                      onClick={() => ocr.setEditing(true)}
                      title="改字"
                      aria-label="改字"
                    >
                      <Pencil size={12.5} aria-hidden="true" />
                    </button>
                    {ocr.result &&
                      ocr.result.candidates
                        .filter((c) => c.toLowerCase() !== ocr.recognizedText.toLowerCase())
                        .slice(0, 2)
                        .map((cand) => (
                          <button
                            key={cand}
                            type="button"
                            className="eng-cand-chip"
                            onClick={() => ocr.setRecognizedText(cand)}
                          >
                            {cand}
                          </button>
                        ))}
                    {!isRewritePhase && !ocr.showSelfGrade && (
                      <button
                        type="button"
                        className="eng-link-muted"
                        onClick={() => ocr.setShowSelfGrade(true)}
                      >
                        自评
                      </button>
                    )}
                    {!isRewritePhase && ocr.showSelfGrade && (
                      <>
                        <button
                          type="button"
                          className="eng-cand-chip is-good"
                          disabled={submitting}
                          onClick={() =>
                            onSubmit({
                              userAnswer: task.correct_answer,
                              via: "self-grade",
                              selfRating: "success",
                            })
                          }
                        >
                          写对了
                        </button>
                        <button
                          type="button"
                          className="eng-cand-chip is-bad"
                          disabled={submitting}
                          onClick={() =>
                            onSubmit({
                              userAnswer: ocr.recognizedText,
                              via: "self-grade",
                              selfRating: "failed",
                            })
                          }
                        >
                          写错了
                        </button>
                      </>
                    )}
                  </div>
                ) : hasStrokes ? (
                  ocr.pendingCountdown ? (
                    <span className="eng-ocr-hint">识别中…</span>
                  ) : ocr.result && !ocr.result.text ? (
                    <div className="eng-ocr-result-group">
                      <span className="eng-ocr-hint">未认清</span>
                      {!isRewritePhase && (
                        <>
                          <button
                            type="button"
                            className="eng-cand-chip is-good"
                            disabled={submitting}
                            onClick={() =>
                              onSubmit({
                                userAnswer: task.correct_answer,
                                via: "self-grade",
                                selfRating: "success",
                              })
                            }
                          >
                            写对了
                          </button>
                          <button
                            type="button"
                            className="eng-cand-chip is-bad"
                            disabled={submitting}
                            onClick={() =>
                              onSubmit({
                                userAnswer: "",
                                via: "self-grade",
                                selfRating: "failed",
                              })
                            }
                          >
                            写错了
                          </button>
                        </>
                      )}
                    </div>
                  ) : null
                ) : null
              ) : null}
            </div>

            {inputMode === "keyboard" && (
              <div className="eng-pad-foot-right">
                {!submitted && (
                  <button
                    type="button"
                    className="eng-link-muted"
                    disabled={submitting}
                    onClick={handleSkipUnknown}
                  >
                    不会
                  </button>
                )}
                <button
                  type="button"
                  className="eng-btn eng-btn-primary"
                  disabled={submitting || !keyboardText.trim()}
                  onClick={() => void handleSubmitAttempt()}
                >
                  <span>{isRewritePhase ? "确认重写" : "提交"}</span>
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
