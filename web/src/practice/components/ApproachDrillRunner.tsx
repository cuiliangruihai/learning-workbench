import React, { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Check, Eye, X } from "lucide-react";
import { isInteractiveTarget } from "@/design-system";
import { formatPracticeError, practiceApi } from "../api";
import { KIND_LABELS } from "../labels";
import { getQuestionApproach } from "../strategies";
import type { DataSourceMode, QuestionItem, SessionSummary } from "../types";
import type { ProgressUpdate } from "../usePractice";
import { RichText } from "./RichText";

interface ApproachDrillRunnerProps {
  questions: QuestionItem[];
  source: DataSourceMode;
  onProgressChange: (questionId: string, update: ProgressUpdate) => void;
  onSessionFinished: (summary: Omit<SessionSummary, "id" | "timestamp">) => void;
  onExit: () => void;
}

export const ApproachDrillRunner: React.FC<ApproachDrillRunnerProps> = ({
  questions,
  source,
  onProgressChange,
  onSessionFinished,
  onExit,
}) => {
  const api = practiceApi[source];
  const [index, setIndex] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [hitCount, setHitCount] = useState(0);
  const [missCount, setMissCount] = useState(0);
  const [finished, setFinished] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const startedAtRef = useRef(Date.now());
  const itemStartRef = useRef(Date.now());

  const current = questions[index];
  const approach = current ? getQuestionApproach(current) : null;

  const grade = useCallback(
    async (thoughtOfIt: boolean) => {
      if (!current || !revealed || submitting) return;
      setError(null);
      setSubmitting(true);
      try {
        const res = await api.recordAttempt({
          questionId: current.id,
          mode: "drill",
          outcome: thoughtOfIt ? "correct" : "wrong",
          durationMs: Date.now() - itemStartRef.current,
          skipAutoFsrs: true,
        });
        onProgressChange(current.id, res);
      } catch (err) {
        setError(formatPracticeError(err, "无法记录作答结果，重试一次。"));
        setSubmitting(false);
        return;
      }

      const nextHit = hitCount + (thoughtOfIt ? 1 : 0);
      const nextMiss = missCount + (thoughtOfIt ? 0 : 1);
      setHitCount(nextHit);
      setMissCount(nextMiss);
      setSubmitting(false);

      if (index + 1 >= questions.length) {
        setFinished(true);
        onSessionFinished({
          mode: "drill",
          label: "思路快练",
          total: nextHit + nextMiss,
          correct: nextHit,
          partial: 0,
          wrong: nextMiss,
          durationMs: Date.now() - startedAtRef.current,
        });
      } else {
        setIndex((prev) => prev + 1);
        setRevealed(false);
        itemStartRef.current = Date.now();
      }
    },
    [
      api,
      current,
      hitCount,
      index,
      missCount,
      onProgressChange,
      onSessionFinished,
      questions.length,
      revealed,
      submitting,
    ],
  );

  useEffect(() => {
    if (finished || !current) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (isInteractiveTarget(event.target)) {
        return;
      }
      if (!revealed && (event.code === "Space" || event.key === "Enter")) {
        event.preventDefault();
        setRevealed(true);
      } else if (revealed && event.key === "1") {
        event.preventDefault();
        void grade(false);
      } else if (revealed && event.key === "2") {
        event.preventDefault();
        void grade(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [current, finished, grade, revealed]);

  if (finished) {
    return (
      <div className="pw-summary-shell" data-testid="approach-summary">
        <div className="pw-summary-card">
          <div className="pw-summary-head">
            <div>
              <span className="pw-mode-tag">思路快练完成</span>
              <h2>本次复盘</h2>
            </div>
          </div>
          <div className="pw-summary-metrics">
            <div className="pw-metric-box">
              <strong className="is-good">{hitCount}</strong>
              <span>想到了</span>
            </div>
            <div className="pw-metric-box">
              <strong className="is-bad">{missCount}</strong>
              <span>没想到</span>
            </div>
          </div>
          <div className="pw-btn-row">
            <button type="button" className="pw-btn pw-btn-primary" onClick={onExit}>
              返回题库
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!current) return null;

  return (
    <div className="pw-runner pw-approach-runner" data-testid="approach-drill-runner">
      <header className="pw-runner-bar">
        <div className="pw-runner-left">
          <button type="button" className="pw-btn pw-btn-ghost pw-btn-sm" onClick={onExit}>
            <ArrowLeft size={15} />
            <span>退出</span>
          </button>
          <div className="pw-runner-title">
            <span className="pw-mode-tag">思路快练</span>
            <strong>{current.subject}</strong>
          </div>
        </div>
        <span className="pw-runner-count">
          {index + 1} / {questions.length}
        </span>
      </header>

      <main className="pw-approach-stage">
        <article className="pw-approach-card">
          <div className="pw-approach-meta">
            <span className={`pw-kind-badge is-${current.kind}`}>{KIND_LABELS[current.kind]}</span>
            <span className="pw-muted">
              {current.subject} / {current.deck}
            </span>
          </div>

          <div className="pw-approach-stem">
            <RichText text={current.stem} />
          </div>

          <p
            className={`wb-field-feedback pw-error-slot${error ? " is-error" : ""}`}
            role={error ? "alert" : undefined}
          >
            {error ?? ""}
          </p>

          {!revealed ? (
            <div className="pw-approach-actions">
              <button
                type="button"
                className="pw-btn pw-btn-primary pw-btn-lg"
                onClick={() => setRevealed(true)}
              >
                <Eye size={16} aria-hidden="true" />
                <span>翻面核对（Space）</span>
              </button>
            </div>
          ) : (
            <div className="pw-approach-back" data-testid="approach-back">
              <div className="pw-approach-cue">
                <strong>{approach?.label ?? "切入思路"}</strong>
                {approach?.lines.map((line, i) => (
                  <div key={i} className="pw-approach-line">
                    <RichText text={line} />
                  </div>
                ))}
              </div>

              <div className="pw-rating-bar">
                <button
                  type="button"
                  className="pw-rate-btn is-again"
                  aria-disabled={submitting || undefined}
                  aria-busy={submitting || undefined}
                  onClick={() => void grade(false)}
                >
                  <span className={`wb-btn-label-stack${submitting ? " is-pending" : ""}`}>
                    <span className="wb-btn-label-idle pw-btn-inline-content">
                      <X size={15} aria-hidden="true" />
                      <span className="pw-keycap">1</span>
                      <span>没想到</span>
                    </span>
                    {submitting && <span className="wb-btn-spinner" aria-hidden="true" />}
                  </span>
                </button>
                <button
                  type="button"
                  className="pw-rate-btn is-good"
                  aria-disabled={submitting || undefined}
                  aria-busy={submitting || undefined}
                  onClick={() => void grade(true)}
                >
                  <span className={`wb-btn-label-stack${submitting ? " is-pending" : ""}`}>
                    <span className="wb-btn-label-idle pw-btn-inline-content">
                      <Check size={15} aria-hidden="true" />
                      <span className="pw-keycap">2</span>
                      <span>想到了</span>
                    </span>
                    {submitting && <span className="wb-btn-spinner" aria-hidden="true" />}
                  </span>
                </button>
              </div>
            </div>
          )}
        </article>
      </main>
    </div>
  );
};
