import React, { useEffect, useRef, useState } from "react";
import {
  Check,
  CheckCircle2,
  Code2,
  Eye,
  FileText,
  PenTool,
  Repeat,
  Sparkles,
  Volume2,
  XCircle,
} from "lucide-react";
import { MathInkBoard } from "../components/MathInkBoard";
import { RichText } from "../components/RichText";
import { SketchCanvas } from "../components/SketchCanvas";
import { resolvePracticeAssetUrl } from "../markdown";
import type { FsrsRating, Outcome, QaSubQuestion } from "../types";
import { useAnswerShortcut } from "../shortcuts";
import { SelfGradeBar } from "./SelfGradeBar";
import type { AdapterRenderProps } from "./types";

type WorkspaceTab = "text" | "code" | "preview" | "sketch";

/**
 * 4. 问答题主交互（左栏/居中卡片）
 */
export const QaMainRenderer: React.FC<AdapterRenderProps<"qa">> = (props) => {
  const { payload } = props.question;
  if (payload.compact) {
    return <CompactQaView {...props} />;
  }
  if (payload.subQuestions && payload.subQuestions.length > 0) {
    return <MultiPartQaMainView {...props} />;
  }
  return <StandardQaMainView {...props} />;
};

/** 问答题右侧工作区（非 math-ink 时的代码/分问/文本工作区） */
export const QaWorkspaceRenderer: React.FC<AdapterRenderProps<"qa">> = (props) => {
  const { payload } = props.question;
  if (payload.compact) return null;
  if (payload.subQuestions && payload.subQuestions.length > 0) {
    return <MultiPartQaWorkspaceView {...props} />;
  }
  return <StandardQaWorkspaceView {...props} />;
};

/* ---------- Mode A: 轻量问答题（概念速记 / 音标听音，支持记忆卡 FSRS 快捷评分） ---------- */
const CompactQaView: React.FC<AdapterRenderProps<"qa">> = ({
  question,
  mode,
  revealed,
  gradedOutcome,
  draftSketch,
  settings,
  inkActive = false,
  source,
  onDraftSketchChange,
  onReveal,
  onSelfGrade,
  onOpenKnowledge,
}) => {
  const { audioUrls, reversible } = question.payload;
  const [reversed, setReversed] = useState(false);
  const [showSketchPad, setShowSketchPad] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    setReversed(false);
    setShowSketchPad(false);
  }, [question.id]);

  const primaryAudio = audioUrls?.[0] ? resolvePracticeAssetUrl(audioUrls[0]) : undefined;

  function playAudio() {
    if (!audioRef.current) return;
    audioRef.current.currentTime = 0;
    void audioRef.current.play().catch(() => {});
  }

  useAnswerShortcut((event) => {
    if (primaryAudio && event.key.toLowerCase() === "r") {
      event.preventDefault();
      playAudio();
    }
  });

  const isPhonetic = question.stem.trim().length <= 16 && Boolean(primaryAudio);
  const frontText = reversed ? question.correctAnswer : question.stem;
  const backText = reversed ? question.stem : question.correctAnswer;

  return (
    <div className="pw-flashcard-wrap">
      {primaryAudio ? <audio ref={audioRef} src={primaryAudio} preload="metadata" /> : null}

      {reversible || !inkActive ? (
        <div className="pw-adapter-tip">
          <div className="pw-btn-row">
            {reversible ? (
              <button
                type="button"
                aria-pressed={reversed}
                className="pw-btn pw-btn-ghost pw-btn-xs"
                onClick={() => setReversed((v) => !v)}
              >
                <Repeat size={13} aria-hidden="true" />
                <span>{reversed ? "切回正向" : "切换反向"}</span>
              </button>
            ) : null}
            {!inkActive ? (
              <button
                type="button"
                aria-pressed={showSketchPad}
                className="pw-btn pw-btn-ghost pw-btn-xs"
                onClick={() => setShowSketchPad((v) => !v)}
              >
                <PenTool size={13} aria-hidden="true" />
                <span>{showSketchPad ? "收起演草纸" : "展开演草纸"}</span>
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      <div className="pw-flashcard-front">
        {reversed && primaryAudio ? (
          <button type="button" className="pw-audio-big-btn" onClick={playAudio}>
            <Volume2 size={22} />
            <span>播放发音（R）</span>
          </button>
        ) : (
          <div className={`pw-stem ${isPhonetic ? "is-phonetic" : ""}`}>
            <RichText text={frontText} onWikiClick={onOpenKnowledge} />
          </div>
        )}
      </div>

      {!inkActive && showSketchPad ? (
        <SketchCanvas
          initialDataUrl={draftSketch}
          questionId={question.id}
          source={source}
          onChange={onDraftSketchChange}
        />
      ) : null}

      {!revealed ? (
        <div className="pw-flashcard-reveal">
          <button type="button" className="pw-btn pw-btn-primary pw-btn-lg" onClick={onReveal}>
            <Eye size={16} />
            <span>
              {reversed
                ? inkActive
                  ? "查看原题（Tab）"
                  : "查看原题（Space）"
                : inkActive
                  ? "查看参考答案（Tab）"
                  : "查看参考答案（Space）"}
            </span>
          </button>
        </div>
      ) : (
        <div className="pw-flashcard-back">
          {primaryAudio && !reversed ? (
            <div className="pw-audio-row">
              <button type="button" className="pw-btn pw-btn-ghost pw-btn-sm" onClick={playAudio}>
                <Volume2 size={15} />
                <span>播放发音（R）</span>
              </button>
            </div>
          ) : null}

          <div className="pw-answer-body">
            <RichText text={backText} onWikiClick={onOpenKnowledge} />
            {question.explanation ? (
              <div className="pw-explanation">
                <strong>解析：</strong>
                <RichText text={question.explanation} onWikiClick={onOpenKnowledge} />
              </div>
            ) : null}
          </div>

          {!gradedOutcome ? (
            <SelfGradeBar
              mode={mode}
              ratingMode={settings.ratingMode}
              showKeycaps={!inkActive && !showSketchPad}
              onSelfGrade={onSelfGrade}
            />
          ) : (
            <div className="pw-answer-status">
              {gradedOutcome === "correct" ? (
                <>
                  <CheckCircle2 size={16} />
                  <span>已记为答对</span>
                </>
              ) : gradedOutcome === "partial" ? (
                <>
                  <Sparkles size={16} />
                  <span>已记为部分掌握</span>
                </>
              ) : (
                <>
                  <XCircle size={16} />
                  <span>已记为待巩固</span>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

/* ---------- Shared Multi-Part Sub-Questions Panel ---------- */
const MultiPartSubQuestionsPanel: React.FC<{
  questionId: string;
  subQuestions: QaSubQuestion[];
  revealed: boolean;
  gradedOutcome: Outcome | null;
  inkActive?: boolean;
  onReveal: () => void;
  onHasAttemptDraftChange?: (hasDraft: boolean) => void;
  onSelfGrade: AdapterRenderProps<"qa">["onSelfGrade"];
  onOpenKnowledge: (title: string) => void;
}> = ({
  questionId,
  subQuestions,
  revealed,
  gradedOutcome,
  inkActive = false,
  onReveal,
  onHasAttemptDraftChange,
  onSelfGrade,
  onOpenKnowledge,
}) => {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [revealedMap, setRevealedMap] = useState<Record<string, boolean>>({});
  const [marks, setMarks] = useState<Record<string, Outcome>>({});
  const [finalizeError, setFinalizeError] = useState("");
  const subqListRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setAnswers({});
    setRevealedMap({});
    setMarks({});
    setFinalizeError("");
  }, [questionId]);

  // Sync global reveal (e.g., Tab shortcut) to open all sub-question answers
  useEffect(() => {
    if (!revealed) return;
    setRevealedMap((prev) => {
      if (subQuestions.every((s) => prev[s.id])) return prev;
      const next: Record<string, boolean> = {};
      for (const s of subQuestions) next[s.id] = true;
      return next;
    });
  }, [revealed, subQuestions]);

  useEffect(() => {
    const hasInput =
      Object.values(answers).some((v) => v.trim().length > 0) || Object.keys(marks).length > 0;
    onHasAttemptDraftChange?.(hasInput);
  }, [answers, marks, onHasAttemptDraftChange]);

  const markedCount = subQuestions.filter((s) => Boolean(marks[s.id])).length;
  const allRevealed = subQuestions.every((s) => Boolean(revealedMap[s.id]));

  const handleRevealAll = () => {
    const next: Record<string, boolean> = {};
    for (const s of subQuestions) next[s.id] = true;
    setRevealedMap(next);
    onReveal();
  };

  const handleFinalize = () => {
    if (gradedOutcome) return;
    if (markedCount === 0) {
      setFinalizeError("先展开并至少自评一小问后再保存。");
      subqListRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
      return;
    }
    setFinalizeError("");
    const outcomes = subQuestions.map((s) => marks[s.id] || "partial");
    const correctCount = outcomes.filter((o) => o === "correct").length;
    const wrongCount = outcomes.filter((o) => o === "wrong").length;
    const overall: Outcome =
      correctCount === subQuestions.length
        ? "correct"
        : wrongCount === subQuestions.length
          ? "wrong"
          : "partial";
    const rating: FsrsRating = overall === "correct" ? 3 : overall === "partial" ? 2 : 1;
    const userAnswer = subQuestions
      .map(
        (s, idx) =>
          `(${idx + 1}) [${marks[s.id] || "partial"}] ${(answers[s.id] || "").trim() || "（未填）"}`,
      )
      .join("\n");
    onReveal();
    onSelfGrade({ outcome: overall, userAnswer, fsrsRating: rating });
  };

  return (
    <div className="pw-subq-section">
      {!allRevealed ? (
        <div className="pw-adapter-tip">
          <button type="button" className="pw-btn pw-btn-ghost pw-btn-xs" onClick={handleRevealAll}>
            <Eye size={13} />
            <span>{inkActive ? "展开全部答案（Tab）" : "展开全部答案"}</span>
          </button>
        </div>
      ) : null}

      <div className="pw-subq-list" ref={subqListRef}>
        {subQuestions.map((sub, idx) => {
          const isOpen = Boolean(revealedMap[sub.id]);
          const mark = marks[sub.id];
          return (
            <div key={sub.id} className={`pw-subq-card ${mark ? `is-${mark}` : ""}`}>
              <div className="pw-subq-head">
                <span className="pw-keycap">({idx + 1})</span>
                <div className="pw-subq-prompt">
                  <RichText text={sub.prompt} onWikiClick={onOpenKnowledge} />
                </div>
              </div>

              <textarea
                rows={2}
                className="pw-subq-input"
                aria-label={`第 ${idx + 1} 问作答`}
                value={answers[sub.id] || ""}
                disabled={Boolean(gradedOutcome)}
                placeholder={`第 ${idx + 1} 问作答（可选）`}
                onChange={(e) => setAnswers((prev) => ({ ...prev, [sub.id]: e.target.value }))}
              />

              {!isOpen ? (
                <div className="pw-btn-row">
                  <button
                    type="button"
                    className="pw-btn pw-btn-ghost pw-btn-xs"
                    onClick={() => {
                      const next = { ...revealedMap, [sub.id]: true };
                      setRevealedMap(next);
                      if (subQuestions.every((s) => Boolean(next[s.id]))) {
                        onReveal();
                      }
                    }}
                  >
                    <Eye size={13} aria-hidden="true" />
                    <span>查看本问答案</span>
                  </button>
                </div>
              ) : (
                <div className="pw-subq-answer">
                  <RichText text={sub.answer} onWikiClick={onOpenKnowledge} />
                  {!gradedOutcome ? (
                    <div className="pw-subq-marks" role="group" aria-label={`第 ${idx + 1} 问自评`}>
                      {(
                        [
                          ["correct", "做对"],
                          ["partial", "部分"],
                          ["wrong", "不会"],
                        ] as const
                      ).map(([val, label]) => (
                        <button
                          key={val}
                          type="button"
                          aria-pressed={mark === val}
                          className={`pw-chip ${mark === val ? "is-active" : ""}`}
                          onClick={() => {
                            if (finalizeError) setFinalizeError("");
                            setMarks((prev) => ({ ...prev, [sub.id]: val }));
                          }}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {!gradedOutcome ? (
        <div className="pw-workspace-footer pw-submit-stack">
          <p
            className={`wb-field-feedback${finalizeError ? " is-error" : ""}`}
            role={finalizeError ? "alert" : undefined}
          >
            {finalizeError}
          </p>
          <button type="button" className="pw-btn pw-btn-primary" onClick={handleFinalize}>
            <Check size={15} aria-hidden="true" />
            <span>
              保存自评（已评 {markedCount}/{subQuestions.length} 问）
            </span>
          </button>
        </div>
      ) : null}
    </div>
  );
};

/* ---------- Mode B: 多问综合问答 ---------- */
const MultiPartQaMainView: React.FC<AdapterRenderProps<"qa">> = (props) => {
  const {
    question,
    revealed,
    gradedOutcome,
    inkActive = false,
    stemOnPaper = false,
    onReveal,
    onOpenKnowledge,
  } = props;
  const subQuestions = question.payload.subQuestions || [];
  if (inkActive && !revealed) {
    if (stemOnPaper) {
      return (
        <div className="pw-qa-ink-controls">
          <div className="pw-qa-reveal-bar is-compact">
            <button type="button" className="pw-btn pw-btn-primary pw-btn-sm" onClick={onReveal}>
              <Eye size={14} />
              <span>展开全部答案（Tab）</span>
            </button>
          </div>
        </div>
      );
    }
    return (
      <div className="pw-scenario-context is-compact">
        <div className="pw-strip-main-row">
          <div className="pw-stem">
            <RichText text={question.stem} onWikiClick={onOpenKnowledge} />
          </div>
          <button type="button" className="pw-btn pw-btn-primary pw-btn-sm" onClick={onReveal}>
            <Eye size={14} />
            <span>展开全部答案（Tab）</span>
          </button>
        </div>
        <ol className="pw-subq-compact-list">
          {subQuestions.map((sub, idx) => (
            <li key={sub.id} className="pw-subq-compact-item">
              <span className="pw-keycap">({idx + 1})</span>
              <span className="pw-subq-compact-prompt">
                <RichText inline text={sub.prompt} onWikiClick={onOpenKnowledge} />
              </span>
            </li>
          ))}
        </ol>
      </div>
    );
  }
  return (
    <div className="pw-scenario-context">
      {!inkActive ? (
        <>
          <span className="pw-scenario-tag">共 {subQuestions.length} 小问</span>
          <div className="pw-stem">
            <RichText text={question.stem} onWikiClick={onOpenKnowledge} />
          </div>
        </>
      ) : null}
      {inkActive ? (
        <MultiPartSubQuestionsPanel
          questionId={question.id}
          subQuestions={subQuestions}
          revealed={revealed}
          gradedOutcome={gradedOutcome}
          inkActive={inkActive}
          onReveal={onReveal}
          onHasAttemptDraftChange={props.onHasAttemptDraftChange}
          onSelfGrade={props.onSelfGrade}
          onOpenKnowledge={onOpenKnowledge}
        />
      ) : null}
      {gradedOutcome ? (
        <div className={`pw-answer-box is-${gradedOutcome}`}>
          <div className="pw-answer-status">
            {gradedOutcome === "correct" ? (
              <>
                <CheckCircle2 size={17} />
                <span>全部答对</span>
              </>
            ) : gradedOutcome === "partial" ? (
              <>
                <Sparkles size={17} />
                <span>部分掌握</span>
              </>
            ) : (
              <>
                <XCircle size={17} />
                <span>待巩固</span>
              </>
            )}
          </div>
          {question.explanation ? (
            <div className="pw-explanation">
              <RichText text={question.explanation} onWikiClick={onOpenKnowledge} />
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
};

const MultiPartQaWorkspaceView: React.FC<AdapterRenderProps<"qa">> = ({
  question,
  revealed,
  gradedOutcome,
  source,
  onHasAttemptDraftChange,
  onReveal,
  onSelfGrade,
  onOpenKnowledge,
}) => {
  const subQuestions = question.payload.subQuestions || [];
  const [paneTab, setPaneTab] = useState<"subq" | "sketch">("subq");

  useEffect(() => {
    setPaneTab("subq");
  }, [question.id]);

  return (
    <section className="pw-card pw-workspace-pane">
      <div className="pw-workspace-head">
        <div className="pw-workspace-tabs" role="group" aria-label="作答工作区">
          <button
            type="button"
            aria-pressed={paneTab === "subq"}
            className={`pw-tab-btn ${paneTab === "subq" ? "is-active" : ""}`}
            onClick={() => setPaneTab("subq")}
          >
            <FileText size={14} aria-hidden="true" />
            <span>分问作答（{subQuestions.length}）</span>
          </button>
          <button
            type="button"
            aria-pressed={paneTab === "sketch"}
            className={`pw-tab-btn ${paneTab === "sketch" ? "is-active" : ""}`}
            onClick={() => setPaneTab("sketch")}
          >
            <PenTool size={14} aria-hidden="true" />
            <span>演草纸</span>
          </button>
        </div>
      </div>

      {paneTab === "sketch" ? (
        <div className="pw-inline-ink-wrap">
          <MathInkBoard source={source} questionId={question.id} />
        </div>
      ) : (
        <MultiPartSubQuestionsPanel
          questionId={question.id}
          subQuestions={subQuestions}
          revealed={revealed}
          gradedOutcome={gradedOutcome}
          onReveal={onReveal}
          onHasAttemptDraftChange={onHasAttemptDraftChange}
          onSelfGrade={onSelfGrade}
          onOpenKnowledge={onOpenKnowledge}
        />
      )}
    </section>
  );
};

/* ---------- Mode C: 标准解答 / 推导 / 代码问答题 ---------- */
const StandardQaMainView: React.FC<AdapterRenderProps<"qa">> = ({
  question,
  mode,
  revealed,
  gradedOutcome,
  draftText,
  settings,
  inkActive = false,
  onReveal,
  onSelfGrade,
  onOpenKnowledge,
}) => {
  const checkpoints = question.payload.checkpoints;
  const [checkedPts, setCheckedPts] = useState<Record<number, boolean>>({});

  useEffect(() => {
    setCheckedPts({});
  }, [question.id]);

  if (!inkActive) {
    return null;
  }

  const checkedCount = Object.values(checkedPts).filter(Boolean).length;

  return (
    <div className="pw-qa-ink-controls">
      {!revealed ? (
        <div className="pw-qa-reveal-bar is-compact">
          <button type="button" className="pw-btn pw-btn-primary pw-btn-sm" onClick={onReveal}>
            <Eye size={14} />
            <span>查看参考解答（Tab）</span>
          </button>
        </div>
      ) : (
        <>
          {checkpoints && checkpoints.length > 0 ? (
            <div className="pw-checkpoints-box">
              <div className="pw-adapter-tip">
                <strong>关键步骤</strong>
                <span>
                  已勾选 {checkedCount} / {checkpoints.length}
                </span>
              </div>
              <div className="pw-checkpoints-list">
                {checkpoints.map((cp, idx) => (
                  <label key={idx} className="pw-checkbox-row">
                    <input
                      type="checkbox"
                      checked={Boolean(checkedPts[idx])}
                      onChange={(e) =>
                        setCheckedPts((prev) => ({ ...prev, [idx]: e.target.checked }))
                      }
                    />
                    <RichText inline text={cp} onWikiClick={onOpenKnowledge} />
                  </label>
                ))}
              </div>
            </div>
          ) : null}

          {!gradedOutcome ? (
            <div className="pw-self-grade">
              <div className="pw-self-grade-head">
                <span className="pw-self-grade-label">自评</span>
              </div>
              <SelfGradeBar
                mode={mode}
                ratingMode={settings.ratingMode}
                showKeycaps={false}
                draftText={draftText}
                onSelfGrade={onSelfGrade}
              />
            </div>
          ) : null}
        </>
      )}
    </div>
  );
};

const StandardQaWorkspaceView: React.FC<AdapterRenderProps<"qa">> = ({
  question,
  mode,
  revealed,
  gradedOutcome,
  draftText,
  settings,
  source,
  onDraftTextChange,
  onReveal,
  onSelfGrade,
  onOpenKnowledge,
}) => {
  const { preferredWorkspace, codeLanguage, checkpoints } = question.payload;
  const [tab, setTab] = useState<WorkspaceTab>(preferredWorkspace || "text");
  const [checkedPts, setCheckedPts] = useState<Record<number, boolean>>({});

  useEffect(() => {
    setTab(preferredWorkspace || "text");
    setCheckedPts({});
  }, [question.id, preferredWorkspace]);

  const checkedCount = Object.values(checkedPts).filter(Boolean).length;

  return (
    <section className="pw-card pw-workspace-pane">
      <div className="pw-workspace-head">
        <div className="pw-workspace-tabs" role="group" aria-label="作答工作区">
          <button
            type="button"
            aria-pressed={tab === "text"}
            className={`pw-tab-btn ${tab === "text" ? "is-active" : ""}`}
            onClick={() => setTab("text")}
          >
            <FileText size={14} aria-hidden="true" />
            <span>文字草稿</span>
          </button>
          <button
            type="button"
            aria-pressed={tab === "code"}
            className={`pw-tab-btn ${tab === "code" ? "is-active" : ""}`}
            onClick={() => setTab("code")}
          >
            <Code2 size={14} aria-hidden="true" />
            <span>{codeLanguage ? `代码（${codeLanguage}）` : "代码"}</span>
          </button>
          <button
            type="button"
            aria-pressed={tab === "preview"}
            className={`pw-tab-btn ${tab === "preview" ? "is-active" : ""}`}
            onClick={() => setTab("preview")}
          >
            <Eye size={14} aria-hidden="true" />
            <span>公式预览</span>
          </button>
          <button
            type="button"
            aria-pressed={tab === "sketch"}
            className={`pw-tab-btn ${tab === "sketch" ? "is-active" : ""}`}
            onClick={() => setTab("sketch")}
          >
            <PenTool size={14} aria-hidden="true" />
            <span>演草纸</span>
          </button>
        </div>
      </div>

      {tab === "text" || tab === "code" ? (
        <textarea
          className={`pw-draft-editor ${tab === "code" ? "is-code" : ""}`}
          aria-label={tab === "code" ? "代码草稿" : "文字草稿"}
          value={draftText}
          onChange={(e) => onDraftTextChange(e.target.value)}
          spellCheck={false}
        />
      ) : tab === "preview" ? (
        <div className="pw-draft-preview">
          {draftText.trim() ? (
            <RichText text={draftText} onWikiClick={onOpenKnowledge} />
          ) : (
            <p className="pw-muted">暂无草稿</p>
          )}
        </div>
      ) : (
        <div className="pw-inline-ink-wrap">
          <MathInkBoard source={source} questionId={question.id} />
        </div>
      )}

      {revealed && checkpoints && checkpoints.length > 0 ? (
        <div className="pw-checkpoints-box">
          <div className="pw-adapter-tip">
            <strong>关键步骤</strong>
            <span>
              已勾选 {checkedCount} / {checkpoints.length}
            </span>
          </div>
          <div className="pw-checkpoints-list">
            {checkpoints.map((cp, idx) => (
              <label key={idx} className="pw-checkbox-row">
                <input
                  type="checkbox"
                  checked={Boolean(checkedPts[idx])}
                  onChange={(e) => setCheckedPts((prev) => ({ ...prev, [idx]: e.target.checked }))}
                />
                <RichText inline text={cp} onWikiClick={onOpenKnowledge} />
              </label>
            ))}
          </div>
        </div>
      ) : null}

      <div className="pw-workspace-footer">
        {!revealed ? (
          <button type="button" className="pw-btn pw-btn-primary pw-btn-lg" onClick={onReveal}>
            <Eye size={16} />
            <span>查看参考解答（Space）</span>
          </button>
        ) : !gradedOutcome ? (
          <div className="pw-self-grade">
            <span className="pw-self-grade-label">自评</span>
            <SelfGradeBar
              mode={mode}
              ratingMode={settings.ratingMode}
              showKeycaps={tab !== "sketch"}
              draftText={draftText}
              onSelfGrade={onSelfGrade}
            />
          </div>
        ) : null}
      </div>
    </section>
  );
};
