import React, { useEffect, useState } from "react";
import { Plus, X } from "lucide-react";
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

  const handleKindChange = (nextKind: QuestionType) => {
    setKind(nextKind);
    if (nextKind === "judge") setCorrectAnswer("对");
    else if (nextKind === "choice") setCorrectAnswer("A");
    else setCorrectAnswer("");
  };

  useEffect(() => {
    if (!open) return;
    setSubject(initialSubject ?? "");
    if (initialKind) handleKindChange(initialKind);
  }, [open, initialKind, initialSubject]);

  if (!open) return null;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!stem.trim()) {
      setError("请填写题干。");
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
      const valid = options.filter((o) => o.text.trim());
      if (valid.length < 2 || !correctAnswer.trim()) {
        setError("选择题至少填写两个选项和正确字母。");
        return;
      }
      payload.options = valid;
    } else if (!correctAnswer.trim()) {
      setError("请填写参考答案。");
      return;
    }

    setSaving(true);
    try {
      await onSubmit(payload);
      setStem("");
      setExplanation("");
      setHint("");
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="pw-modal-backdrop" onClick={onClose}>
      <div
        className="pw-modal"
        role="dialog"
        aria-label="录入新题目"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="pw-modal-header">
          <h3>录入新题</h3>
          <button type="button" className="pw-icon-btn" onClick={onClose} aria-label="关闭">
            <X size={18} />
          </button>
        </div>

        <form className="pw-form" onSubmit={handleSave}>
          <div className="pw-form-field">
            <span>题型</span>
            <div className="pw-seg-row">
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
              <div className="pw-seg-row">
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
                value={deck}
                onChange={(e) => setDeck(e.target.value)}
                placeholder="自定义练习"
              />
            </label>
          </div>

          <label className="pw-form-field">
            <span>题干</span>
            <textarea
              rows={4}
              value={stem}
              onChange={(e) => setStem(e.target.value)}
              placeholder={kind === "fill" ? "________" : ""}
            />
          </label>

          {kind === "choice" ? (
            <div className="pw-form-field">
              <span>选项</span>
              <div className="pw-options-editor">
                {options.map((opt, idx) => (
                  <div key={opt.key} className="pw-option-edit-row">
                    <span className="pw-keycap">{opt.key}</span>
                    <input
                      value={opt.text}
                      onChange={(e) => {
                        const next = [...options];
                        next[idx] = { ...opt, text: e.target.value };
                        setOptions(next);
                      }}
                      placeholder={`选项 ${opt.key}`}
                    />
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          <div className="pw-form-field">
            <span>
              {kind === "choice"
                ? "正确选项（单选如 B，多选如 AC）"
                : kind === "judge"
                  ? "正确答案"
                  : kind === "fill"
                    ? "参考答案（多空用顿号 `、` 分隔；代码空用 `[1]` `val1` `[2]` `val2`）"
                    : "参考答案 / 解法 / 代码"}
            </span>
            {kind === "judge" ? (
              <div className="pw-seg-row">
                {["对", "错"].map((v) => (
                  <button
                    key={v}
                    type="button"
                    className={`pw-chip ${correctAnswer === v ? "is-active" : ""}`}
                    onClick={() => setCorrectAnswer(v)}
                  >
                    {v}
                  </button>
                ))}
              </div>
            ) : kind === "choice" || kind === "fill" ? (
              <input value={correctAnswer} onChange={(e) => setCorrectAnswer(e.target.value)} />
            ) : (
              <textarea
                rows={4}
                value={correctAnswer}
                onChange={(e) => setCorrectAnswer(e.target.value)}
              />
            )}
          </div>

          <div className="pw-form-row">
            <label>
              <span>简要解析</span>
              <input value={explanation} onChange={(e) => setExplanation(e.target.value)} />
            </label>
            <label>
              <span>关联知识笔记</span>
              <input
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
            <span>纳入 FSRS 长期记忆</span>
          </label>

          {error ? <p className="pw-error-inline">{error}</p> : null}

          <div className="pw-modal-footer">
            <button type="button" className="pw-btn pw-btn-ghost" onClick={onClose}>
              取消
            </button>
            <button type="submit" className="pw-btn pw-btn-primary" disabled={saving}>
              <Plus size={15} />
              <span>{saving ? "写入中…" : "保存题目"}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
