import React, { useEffect, useId, useRef, useState } from "react";
import { Plus, X } from "lucide-react";
import { submitOnModEnter, useDialogFocus } from "@/design-system";
import { formatPracticeError } from "../api";
import { KIND_LABELS, KIND_ORDER } from "../labels";
import type { ChoiceOption, CreateQuestionInput, QuestionType } from "../types";

interface CreateQuestionModalProps {
  open: boolean;
  initialKind?: QuestionType;
  initialSubject?: string;
  existingSubjects: string[];
  onClose: () => void;
  onSubmit: (input: CreateQuestionInput) => Promise<void>;
}

interface FieldErrors {
  stem?: string;
  options?: string;
  correctAnswer?: string;
}

export const CreateQuestionModal: React.FC<CreateQuestionModalProps> = ({
  open,
  initialKind,
  initialSubject,
  existingSubjects,
  onClose,
  onSubmit,
}) => {
  const [subject, setSubject] = useState(initialSubject ?? "");
  const [deck, setDeck] = useState("");
  const [kind, setKind] = useState<QuestionType>(initialKind || "choice");
  const [stem, setStem] = useState("");
  const [options, setOptions] = useState<ChoiceOption[]>([
    { key: "A", text: "" },
    { key: "B", text: "" },
    { key: "C", text: "" },
    { key: "D", text: "" },
  ]);
  const [correctAnswer, setCorrectAnswer] = useState("A");
  const [explanation, setExplanation] = useState("");
  const [hint, setHint] = useState("");
  const [knowledgeInput, setKnowledgeInput] = useState("");
  const [addToFsrs, setAddToFsrs] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});

  const baseId = useId();
  const modalRef = useRef<HTMLDivElement | null>(null);
  const stemRef = useRef<HTMLTextAreaElement | null>(null);
  const firstOptionRef = useRef<HTMLInputElement | null>(null);
  const answerInputRef = useRef<HTMLInputElement | null>(null);
  const answerAreaRef = useRef<HTMLTextAreaElement | null>(null);

  const handleKindChange = (nextKind: QuestionType) => {
    setKind(nextKind);
    setFieldErrors((prev) => ({ ...prev, options: undefined, correctAnswer: undefined }));
    if (nextKind === "judge") setCorrectAnswer("对");
    else if (nextKind === "choice") setCorrectAnswer("A");
    else setCorrectAnswer("");
  };

  useEffect(() => {
    if (!open) return;
    setSubject(initialSubject ?? "");
    setError(null);
    setFieldErrors({});
    if (initialKind) handleKindChange(initialKind);
  }, [open, initialKind, initialSubject]);

  useDialogFocus({
    open,
    containerRef: modalRef,
    initialFocusRef: stemRef,
    onClose: () => {
      if (!saving) onClose();
    },
    closeOnEscape: !saving,
  });

  if (!open) return null;

  const validateStem = (val: string) => (val.trim() ? undefined : "填写题干后再保存。");
  const validateOptions = (opts: ChoiceOption[]) =>
    kind === "choice" && opts.filter((o) => o.text.trim()).length < 2
      ? "选择题至少填写 2 个选项。"
      : undefined;
  const validateAnswer = (val: string) =>
    val.trim()
      ? undefined
      : kind === "choice"
        ? "填写正确选项后再保存。"
        : "填写参考答案后再保存。";

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setError(null);

    const stemErr = validateStem(stem);
    const optionsErr = validateOptions(options);
    const answerErr = validateAnswer(correctAnswer);
    if (stemErr || optionsErr || answerErr) {
      setFieldErrors({ stem: stemErr, options: optionsErr, correctAnswer: answerErr });
      if (stemErr) stemRef.current?.focus();
      else if (optionsErr) firstOptionRef.current?.focus();
      else (answerInputRef.current ?? answerAreaRef.current)?.focus();
      return;
    }

    const knowledgeLinks = knowledgeInput
      .split(/[,，\s]+/)
      .map((s) => s.replace(/^\[\[|\]\]$/g, "").trim())
      .filter(Boolean);

    const payload: CreateQuestionInput = {
      subject: subject.trim() || "综合练习",
      deck: deck.trim() || "自定义练习",
      kind,
      stem: stem.trim(),
      correctAnswer: correctAnswer.trim(),
      explanation: explanation.trim() || undefined,
      hint: hint.trim() || undefined,
      knowledgeLinks,
      addToFsrs,
    };

    if (kind === "choice") {
      payload.options = options.filter((o) => o.text.trim());
    }

    setSaving(true);
    try {
      await onSubmit(payload);
      setStem("");
      setExplanation("");
      setHint("");
      setFieldErrors({});
      onClose();
    } catch (err) {
      setError(formatPracticeError(err, "无法保存题目，检查工作台服务后重试。"));
    } finally {
      setSaving(false);
    }
  };

  const stemId = `${baseId}-stem`;
  const stemErrId = `${baseId}-stem-err`;
  const optionsErrId = `${baseId}-opts-err`;
  const answerErrId = `${baseId}-ans-err`;
  const answerId = `${baseId}-ans`;

  return (
    <div
      className="pw-modal-backdrop"
      onClick={() => {
        if (!saving) onClose();
      }}
    >
      <div
        ref={modalRef}
        tabIndex={-1}
        className="pw-modal"
        role="dialog"
        aria-modal="true"
        aria-label="录入新题"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="pw-modal-header">
          <h3>录入新题</h3>
          <button
            type="button"
            className="pw-icon-btn"
            aria-disabled={saving || undefined}
            onClick={() => {
              if (!saving) onClose();
            }}
            aria-label="关闭录入新题"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <form className="pw-form" noValidate onSubmit={handleSave}>
          <div className="pw-form-field">
            <span>题型</span>
            <div className="pw-seg-row" role="group" aria-label="题型">
              {KIND_ORDER.map((k) => {
                const selected =
                  k === "choice" ? kind === "choice" || kind === "judge" : kind === k;
                return (
                  <button
                    key={k}
                    type="button"
                    aria-pressed={selected}
                    className={`pw-chip ${selected ? "is-active" : ""}`}
                    onClick={() => handleKindChange(k)}
                  >
                    {KIND_LABELS[k]}
                  </button>
                );
              })}
            </div>
            {kind === "choice" || kind === "judge" ? (
              <div className="pw-seg-row" role="group" aria-label="选择子类型">
                <button
                  type="button"
                  aria-pressed={kind === "choice"}
                  className={`pw-chip ${kind === "choice" ? "is-active" : ""}`}
                  onClick={() => handleKindChange("choice")}
                >
                  普通选项
                </button>
                <button
                  type="button"
                  aria-pressed={kind === "judge"}
                  className={`pw-chip ${kind === "judge" ? "is-active" : ""}`}
                  onClick={() => handleKindChange("judge")}
                >
                  对错判断
                </button>
              </div>
            ) : null}
          </div>

          <div className="pw-form-row">
            <label>
              <span>学科（可选）</span>
              <input
                type="text"
                list="pw-subject-list"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="综合练习"
              />
              <datalist id="pw-subject-list">
                {existingSubjects.map((s) => (
                  <option key={s} value={s} />
                ))}
              </datalist>
            </label>
            <label>
              <span>题组（可选）</span>
              <input
                type="text"
                value={deck}
                onChange={(e) => setDeck(e.target.value)}
                placeholder="自定义练习"
              />
            </label>
          </div>

          <div className="pw-form-field">
            <label htmlFor={stemId}>题干</label>
            <textarea
              id={stemId}
              ref={stemRef}
              rows={4}
              value={stem}
              aria-invalid={fieldErrors.stem ? true : undefined}
              aria-describedby={stemErrId}
              onBlur={() => setFieldErrors((prev) => ({ ...prev, stem: validateStem(stem) }))}
              onChange={(e) => {
                const next = e.target.value;
                setStem(next);
                if (fieldErrors.stem) {
                  setFieldErrors((prev) => ({ ...prev, stem: validateStem(next) }));
                }
              }}
              onKeyDown={submitOnModEnter}
              placeholder={kind === "fill" ? "________" : ""}
            />
            <span
              id={stemErrId}
              className={`wb-field-feedback${fieldErrors.stem ? " is-error" : ""}`}
              role={fieldErrors.stem ? "alert" : undefined}
            >
              {fieldErrors.stem ?? ""}
            </span>
          </div>

          {kind === "choice" ? (
            <div className="pw-form-field">
              <span>选项</span>
              <div className="pw-options-editor">
                {options.map((opt, idx) => (
                  <label key={opt.key} className="pw-option-edit-row">
                    <span className="pw-keycap">{opt.key}</span>
                    <input
                      ref={idx === 0 ? firstOptionRef : undefined}
                      type="text"
                      aria-label={`选项 ${opt.key}`}
                      aria-invalid={fieldErrors.options ? true : undefined}
                      aria-describedby={optionsErrId}
                      value={opt.text}
                      onBlur={() => {
                        if (fieldErrors.options) {
                          setFieldErrors((prev) => ({
                            ...prev,
                            options: validateOptions(options),
                          }));
                        }
                      }}
                      onChange={(e) => {
                        const next = [...options];
                        next[idx] = { ...opt, text: e.target.value };
                        setOptions(next);
                        if (fieldErrors.options) {
                          setFieldErrors((prev) => ({ ...prev, options: validateOptions(next) }));
                        }
                      }}
                    />
                  </label>
                ))}
              </div>
              <span
                id={optionsErrId}
                className={`wb-field-feedback${fieldErrors.options ? " is-error" : ""}`}
                role={fieldErrors.options ? "alert" : undefined}
              >
                {fieldErrors.options ?? ""}
              </span>
            </div>
          ) : null}

          <div className="pw-form-field">
            {kind === "judge" ? (
              <span>正确答案</span>
            ) : (
              <label htmlFor={answerId}>
                {kind === "choice"
                  ? "正确选项（单选如 B，多选如 AC）"
                  : kind === "fill"
                    ? "参考答案（多空用顿号 `、` 分隔；代码空用 `[1]` `val1` `[2]` `val2`）"
                    : "参考答案 / 解法 / 代码"}
              </label>
            )}
            {kind === "judge" ? (
              <div className="pw-seg-row" role="group" aria-label="正确答案">
                {["对", "错"].map((v) => (
                  <button
                    key={v}
                    type="button"
                    aria-pressed={correctAnswer === v}
                    className={`pw-chip ${correctAnswer === v ? "is-active" : ""}`}
                    onClick={() => setCorrectAnswer(v)}
                  >
                    {v}
                  </button>
                ))}
              </div>
            ) : kind === "choice" || kind === "fill" ? (
              <input
                ref={answerInputRef}
                id={answerId}
                type="text"
                autoCapitalize={kind === "choice" ? "characters" : undefined}
                spellCheck={kind === "choice" ? false : undefined}
                aria-invalid={fieldErrors.correctAnswer ? true : undefined}
                aria-describedby={answerErrId}
                value={correctAnswer}
                onBlur={() =>
                  setFieldErrors((prev) => ({
                    ...prev,
                    correctAnswer: validateAnswer(correctAnswer),
                  }))
                }
                onChange={(e) => {
                  const next = e.target.value;
                  setCorrectAnswer(next);
                  if (fieldErrors.correctAnswer) {
                    setFieldErrors((prev) => ({ ...prev, correctAnswer: validateAnswer(next) }));
                  }
                }}
              />
            ) : (
              <textarea
                ref={answerAreaRef}
                id={answerId}
                rows={4}
                aria-invalid={fieldErrors.correctAnswer ? true : undefined}
                aria-describedby={answerErrId}
                value={correctAnswer}
                onBlur={() =>
                  setFieldErrors((prev) => ({
                    ...prev,
                    correctAnswer: validateAnswer(correctAnswer),
                  }))
                }
                onChange={(e) => {
                  const next = e.target.value;
                  setCorrectAnswer(next);
                  if (fieldErrors.correctAnswer) {
                    setFieldErrors((prev) => ({ ...prev, correctAnswer: validateAnswer(next) }));
                  }
                }}
                onKeyDown={submitOnModEnter}
              />
            )}
            {kind !== "judge" ? (
              <span
                id={answerErrId}
                className={`wb-field-feedback${fieldErrors.correctAnswer ? " is-error" : ""}`}
                role={fieldErrors.correctAnswer ? "alert" : undefined}
              >
                {fieldErrors.correctAnswer ?? ""}
              </span>
            ) : null}
          </div>

          <div className="pw-form-row">
            <label>
              <span>简要解析</span>
              <input
                type="text"
                value={explanation}
                onChange={(e) => setExplanation(e.target.value)}
              />
            </label>
            <label>
              <span>关联知识笔记</span>
              <input
                type="text"
                value={knowledgeInput}
                onChange={(e) => setKnowledgeInput(e.target.value)}
                placeholder="逗号分隔"
              />
            </label>
          </div>

          <label className="pw-checkbox-row">
            <input
              type="checkbox"
              checked={addToFsrs}
              onChange={(e) => setAddToFsrs(e.target.checked)}
            />
            <span>加入 FSRS</span>
          </label>

          <p
            className={`wb-field-feedback pw-error-slot${error ? " is-error" : ""}`}
            role={error ? "alert" : undefined}
          >
            {error ?? ""}
          </p>

          <div className="pw-modal-footer">
            <button
              type="button"
              className="pw-btn pw-btn-ghost"
              aria-disabled={saving || undefined}
              onClick={() => {
                if (!saving) onClose();
              }}
            >
              取消
            </button>
            <button
              type="submit"
              className="pw-btn pw-btn-primary"
              aria-disabled={saving || undefined}
              aria-busy={saving || undefined}
            >
              <span className={`wb-btn-label-stack${saving ? " is-pending" : ""}`}>
                <span className="wb-btn-label-idle pw-btn-inline-content">
                  <Plus size={15} aria-hidden="true" />
                  <span>保存题目</span>
                </span>
                {saving && <span className="wb-btn-spinner" aria-hidden="true" />}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
