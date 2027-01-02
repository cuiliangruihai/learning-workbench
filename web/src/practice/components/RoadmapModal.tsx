import React, { useEffect, useId, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Plus, Trash2, X } from "lucide-react";
import { submitOnModEnter, useDialogFocus } from "@/design-system";
import { formatPracticeError } from "../api";
import {
  ROADMAP_IMPORT_TEMPLATE,
  ROADMAP_STATUS_OPTIONS,
  parseRoadmapImport,
  splitLines,
  splitTokens,
} from "../roadmap";
import type { LearningRoadmap, RoadmapInput, RoadmapMilestoneInput, RoadmapStatus } from "../types";

export type RoadmapModalMode = "create" | "edit" | "import";

interface RoadmapModalProps {
  mode: RoadmapModalMode | null;
  roadmap: LearningRoadmap | null;
  fallbackFocusRef?: React.RefObject<HTMLElement | null>;
  onClose: () => void;
  onSave: (input: RoadmapInput) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}

interface DraftMilestone {
  id: string;
  clusterId?: string;
  title: string;
  question: string;
  passCriteria: string;
  status: RoadmapStatus;
  dependsOn: string[];
  sourcesText: string;
  decksText: string;
  knowledgeText: string;
  material: string;
  note: string;
}

function makeDraftMilestone(seed?: Partial<DraftMilestone>): DraftMilestone {
  const randomId = `ms_${Math.random().toString(36).slice(2, 8)}`;
  return {
    id: seed?.id || randomId,
    clusterId: seed?.clusterId,
    title: seed?.title ?? "",
    question: seed?.question ?? "",
    passCriteria: seed?.passCriteria ?? "",
    status: seed?.status ?? "pending",
    dependsOn: seed?.dependsOn ?? [],
    sourcesText: seed?.sourcesText ?? "",
    decksText: seed?.decksText ?? "",
    knowledgeText: seed?.knowledgeText ?? "",
    material: seed?.material ?? "",
    note: seed?.note ?? "",
  };
}

export const RoadmapModal: React.FC<RoadmapModalProps> = ({
  mode,
  roadmap,
  fallbackFocusRef,
  onClose,
  onSave,
  onDelete,
}) => {
  const [title, setTitle] = useState("");
  const [goal, setGoal] = useState("");
  const [skipText, setSkipText] = useState("");
  const [sourcesText, setSourcesText] = useState("");
  const [milestones, setMilestones] = useState<DraftMilestone[]>([]);
  const [importText, setImportText] = useState("");
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [titleError, setTitleError] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [milestoneErrors, setMilestoneErrors] = useState<Record<string, string>>({});

  const baseId = useId();
  const modalRef = useRef<HTMLDivElement | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const importInputRef = useRef<HTMLTextAreaElement | null>(null);
  const milestoneTitleRefs = useRef<Record<string, HTMLInputElement | null>>({});

  useEffect(() => {
    if (!mode) return;
    setError(null);
    setTitleError(null);
    setImportError(null);
    setMilestoneErrors({});
    setConfirmDelete(false);
    if (mode === "edit" && roadmap) {
      setTitle(roadmap.title);
      setGoal(roadmap.goal);
      setSkipText(roadmap.skip.join("\n"));
      setSourcesText(roadmap.sources.join("\n"));
      setMilestones(
        roadmap.milestones.map((m) =>
          makeDraftMilestone({
            id: m.id,
            clusterId: m.clusterId,
            title: m.title,
            question: m.question,
            passCriteria: m.passCriteria,
            status: m.status,
            dependsOn: m.dependsOn,
            sourcesText: m.sources.join("，"),
            decksText: m.decks.join("，"),
            knowledgeText: m.knowledgeLinks.join("，"),
            material: m.material,
            note: m.note,
          }),
        ),
      );
    } else if (mode === "create") {
      setTitle("");
      setGoal("");
      setSkipText("");
      setSourcesText("");
      setMilestones([makeDraftMilestone({ status: "active" })]);
    } else {
      setImportText("");
    }
  }, [mode, roadmap]);

  const busy = saving || deleting;

  useDialogFocus({
    open: Boolean(mode),
    containerRef: modalRef,
    initialFocusRef: mode === "import" ? importInputRef : titleInputRef,
    fallbackFocusRef,
    onClose: () => {
      if (!busy) onClose();
    },
    closeOnEscape: !busy,
  });

  if (!mode) return null;

  const updateMilestone = (index: number, patch: Partial<DraftMilestone>) => {
    setMilestones((prev) => prev.map((m, i) => (i === index ? { ...m, ...patch } : m)));
  };

  const moveMilestone = (index: number, delta: -1 | 1) => {
    setMilestones((prev) => {
      const nextIdx = index + delta;
      if (nextIdx < 0 || nextIdx >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(index, 1);
      copy.splice(nextIdx, 0, item);
      return copy;
    });
  };

  const removeMilestone = (index: number) => {
    setMilestones((prev) => {
      if (prev.length <= 1) return prev;
      const removedId = prev[index].id;
      return prev
        .filter((_, i) => i !== index)
        .map((m) => ({ ...m, dependsOn: m.dependsOn.filter((id) => id !== removedId) }));
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError(null);
    let payload: RoadmapInput;

    if (mode === "import") {
      try {
        payload = parseRoadmapImport(importText);
        setImportError(null);
      } catch (err) {
        setImportError(formatPracticeError(err, "JSON 格式无效，对照示例检查结构后重试。"));
        importInputRef.current?.focus();
        return;
      }
    } else {
      const cleanTitle = title.trim();
      const nextMsErrors: Record<string, string> = {};
      let firstInvalidMsId: string | null = null;
      for (const m of milestones) {
        if (!m.title.trim()) {
          nextMsErrors[m.id] = "填写关口标题后再保存。";
          if (!firstInvalidMsId) firstInvalidMsId = m.id;
        }
      }
      if (!cleanTitle || firstInvalidMsId) {
        setTitleError(cleanTitle ? null : "填写路线图标题后再保存。");
        setMilestoneErrors(nextMsErrors);
        if (!cleanTitle) titleInputRef.current?.focus();
        else if (firstInvalidMsId) milestoneTitleRefs.current[firstInvalidMsId]?.focus();
        return;
      }
      setTitleError(null);
      setMilestoneErrors({});
      const validIds = new Set(milestones.map((m) => m.id));
      const cleanMilestones: RoadmapMilestoneInput[] = milestones.map((m) => ({
        id: m.id,
        ...(m.clusterId ? { clusterId: m.clusterId } : {}),
        title: m.title.trim(),
        question: m.question.trim(),
        passCriteria: m.passCriteria.trim(),
        status: m.status,
        dependsOn: m.dependsOn.filter((dep) => dep !== m.id && validIds.has(dep)),
        sources: splitTokens(m.sourcesText),
        decks: splitTokens(m.decksText),
        knowledgeLinks: splitTokens(m.knowledgeText),
        material: m.material,
        note: m.note.trim(),
      }));
      payload = {
        ...(mode === "edit" && roadmap ? { id: roadmap.id } : {}),
        title: cleanTitle,
        goal: goal.trim(),
        skip: splitLines(skipText),
        sources: splitLines(sourcesText),
        ...(mode === "edit" && roadmap?.clusters?.length ? { clusters: roadmap.clusters } : {}),
        milestones: cleanMilestones,
        ...(mode === "edit" && roadmap?.edges?.length
          ? {
              edges: roadmap.edges.filter(
                (edge) => validIds.has(edge.from) && validIds.has(edge.to),
              ),
            }
          : {}),
      };
    }

    setSaving(true);
    try {
      await onSave(payload);
      onClose();
    } catch (err) {
      setError(
        formatPracticeError(
          err,
          mode === "import"
            ? "无法导入路线图，检查内容和工作台服务后重试。"
            : "无法保存路线图，检查工作台服务后重试。",
        ),
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!roadmap || busy) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setDeleting(true);
    setError(null);
    try {
      await onDelete(roadmap.id);
      onClose();
    } catch (err) {
      setError(formatPracticeError(err, "无法删除路线图，检查工作台服务后重试。"));
    } finally {
      setDeleting(false);
    }
  };

  const heading = mode === "import" ? "导入路线图" : mode === "edit" ? "编辑路线图" : "新建路线图";
  const titleErrId = `${baseId}-title-err`;
  const importId = `${baseId}-import-json`;
  const importErrId = `${baseId}-import-err`;

  return (
    <div
      className="pw-modal-backdrop"
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      <div
        ref={modalRef}
        tabIndex={-1}
        className="pw-modal pw-rm-modal"
        role="dialog"
        aria-modal="true"
        aria-label={heading}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="pw-modal-header">
          <h3>{heading}</h3>
          <button
            type="button"
            className="pw-icon-btn"
            aria-disabled={busy || undefined}
            onClick={() => {
              if (!busy) onClose();
            }}
            aria-label={`关闭${heading}`}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <form className="pw-form" noValidate onSubmit={handleSubmit}>
          {mode === "import" ? (
            <>
              <div className="pw-rm-import-bar">
                <label htmlFor={importId} className="pw-muted">
                  路线图 JSON
                </label>
                <button
                  type="button"
                  className="pw-btn pw-btn-ghost pw-btn-xs"
                  onClick={() => {
                    setImportText(ROADMAP_IMPORT_TEMPLATE);
                    if (importError) setImportError(null);
                  }}
                >
                  填入示例
                </button>
              </div>
              <textarea
                id={importId}
                ref={importInputRef}
                className="pw-textarea pw-rm-code-input"
                aria-label="路线图 JSON"
                aria-invalid={importError ? true : undefined}
                aria-describedby={importErrId}
                autoCapitalize="off"
                autoCorrect="off"
                rows={14}
                value={importText}
                onChange={(e) => {
                  const next = e.target.value;
                  setImportText(next);
                  if (importError) {
                    try {
                      parseRoadmapImport(next);
                      setImportError(null);
                    } catch (err) {
                      setImportError(
                        formatPracticeError(err, "JSON 格式无效，对照示例检查结构后重试。"),
                      );
                    }
                  }
                }}
                onKeyDown={submitOnModEnter}
                spellCheck={false}
              />
              <span
                id={importErrId}
                className={`wb-field-feedback${importError ? " is-error" : ""}`}
                role={importError ? "alert" : undefined}
              >
                {importError ?? ""}
              </span>
            </>
          ) : (
            <>
              <label className="pw-field">
                <span>标题</span>
                <input
                  ref={titleInputRef}
                  type="text"
                  className="pw-input"
                  value={title}
                  aria-invalid={titleError ? true : undefined}
                  aria-describedby={titleErrId}
                  onBlur={() => setTitleError(title.trim() ? null : "填写路线图标题后再保存。")}
                  onChange={(e) => {
                    const next = e.target.value;
                    setTitle(next);
                    if (titleError && next.trim()) setTitleError(null);
                  }}
                />
                <span
                  id={titleErrId}
                  className={`wb-field-feedback${titleError ? " is-error" : ""}`}
                  role={titleError ? "alert" : undefined}
                >
                  {titleError ?? ""}
                </span>
              </label>

              <label className="pw-field">
                <span>目标</span>
                <input
                  type="text"
                  className="pw-input"
                  value={goal}
                  onChange={(e) => setGoal(e.target.value)}
                />
              </label>

              <div className="pw-form-row">
                <label className="pw-field">
                  <span>先跳过（每行一项）</span>
                  <textarea
                    className="pw-textarea"
                    rows={3}
                    value={skipText}
                    onChange={(e) => setSkipText(e.target.value)}
                    onKeyDown={submitOnModEnter}
                  />
                </label>
                <label className="pw-field">
                  <span>参考来源（每行一项）</span>
                  <textarea
                    className="pw-textarea"
                    rows={3}
                    value={sourcesText}
                    onChange={(e) => setSourcesText(e.target.value)}
                    onKeyDown={submitOnModEnter}
                  />
                </label>
              </div>

              <div className="pw-rm-editor-head">
                <span>关口</span>
                <button
                  type="button"
                  className="pw-btn pw-btn-ghost pw-btn-xs"
                  disabled={milestones.length >= 12}
                  onClick={() => setMilestones((prev) => [...prev, makeDraftMilestone()])}
                >
                  <Plus size={13} aria-hidden="true" /> 添加关口
                </button>
              </div>

              <div className="pw-rm-editor-list">
                {milestones.map((m, idx) => {
                  const msErr = milestoneErrors[m.id];
                  const msErrId = `${baseId}-ms-${m.id}-err`;
                  return (
                    <div key={m.id} className="pw-rm-editor-item">
                      <div className="pw-rm-editor-row">
                        <span className="pw-rm-editor-idx">{idx + 1}</span>
                        <input
                          ref={(el) => {
                            milestoneTitleRefs.current[m.id] = el;
                          }}
                          type="text"
                          className="pw-input"
                          aria-label={`关口 ${idx + 1} 标题`}
                          aria-invalid={msErr ? true : undefined}
                          aria-describedby={msErrId}
                          placeholder="关口标题"
                          value={m.title}
                          onBlur={() => {
                            if (!m.title.trim()) {
                              setMilestoneErrors((prev) => ({
                                ...prev,
                                [m.id]: "填写关口标题后再保存。",
                              }));
                            }
                          }}
                          onChange={(e) => {
                            const next = e.target.value;
                            updateMilestone(idx, { title: next });
                            if (msErr && next.trim()) {
                              setMilestoneErrors((prev) => {
                                const copy = { ...prev };
                                delete copy[m.id];
                                return copy;
                              });
                            }
                          }}
                        />
                        <select
                          className="pw-select"
                          aria-label={`关口 ${idx + 1} 状态`}
                          value={m.status}
                          onChange={(e) =>
                            updateMilestone(idx, { status: e.target.value as RoadmapStatus })
                          }
                        >
                          {ROADMAP_STATUS_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          className="pw-icon-btn"
                          aria-label={`上移关口 ${idx + 1}`}
                          disabled={idx === 0}
                          onClick={() => moveMilestone(idx, -1)}
                        >
                          <ArrowUp size={14} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="pw-icon-btn"
                          aria-label={`下移关口 ${idx + 1}`}
                          disabled={idx === milestones.length - 1}
                          onClick={() => moveMilestone(idx, 1)}
                        >
                          <ArrowDown size={14} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="pw-icon-btn"
                          aria-label={`删除关口 ${idx + 1}`}
                          disabled={milestones.length <= 1}
                          onClick={() => removeMilestone(idx)}
                        >
                          <Trash2 size={14} aria-hidden="true" />
                        </button>
                      </div>
                      <span
                        id={msErrId}
                        className={`wb-field-feedback${msErr ? " is-error" : ""}`}
                        role={msErr ? "alert" : undefined}
                      >
                        {msErr ?? ""}
                      </span>
                      <input
                        type="text"
                        className="pw-input"
                        aria-label={`关口 ${idx + 1} 核心问题`}
                        placeholder="核心问题"
                        value={m.question}
                        onChange={(e) => updateMilestone(idx, { question: e.target.value })}
                      />
                      <input
                        type="text"
                        className="pw-input"
                        aria-label={`关口 ${idx + 1} 过关标准`}
                        placeholder="过关标准"
                        value={m.passCriteria}
                        onChange={(e) => updateMilestone(idx, { passCriteria: e.target.value })}
                      />
                      <div className="pw-form-row">
                        <input
                          type="text"
                          className="pw-input"
                          aria-label={`关口 ${idx + 1} 关联题组`}
                          placeholder="关联题组（逗号分隔）"
                          value={m.decksText}
                          onChange={(e) => updateMilestone(idx, { decksText: e.target.value })}
                        />
                        <input
                          type="text"
                          className="pw-input"
                          aria-label={`关口 ${idx + 1} 参考来源`}
                          placeholder="参考来源（逗号分隔）"
                          value={m.sourcesText}
                          onChange={(e) => updateMilestone(idx, { sourcesText: e.target.value })}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}

          <p
            className={`wb-field-feedback pw-error-slot${error ? " is-error" : ""}`}
            role={error ? "alert" : undefined}
          >
            {error ?? ""}
          </p>

          {mode === "edit" && roadmap && confirmDelete ? (
            <div
              className="pw-empty-box"
              role="alertdialog"
              aria-label={`删除路线图「${roadmap.title}」？`}
            >
              <p>
                <strong>删除路线图「{roadmap.title}」？</strong>
                其中的 {roadmap.milestones.length} 个关口、学习资料和备注将永久删除，无法恢复。
              </p>
              <div className="pw-btn-row">
                <button
                  type="button"
                  className="pw-btn pw-btn-ghost pw-btn-sm"
                  aria-disabled={deleting || undefined}
                  onClick={() => {
                    if (!deleting) setConfirmDelete(false);
                  }}
                >
                  保留路线图
                </button>
                <button
                  type="button"
                  className="pw-btn pw-btn-ghost pw-btn-sm is-bad-text"
                  aria-disabled={deleting || undefined}
                  aria-busy={deleting || undefined}
                  onClick={() => void handleDelete()}
                >
                  {deleting ? "删除中…" : "删除路线图"}
                </button>
              </div>
            </div>
          ) : null}

          <div className="pw-modal-footer pw-rm-modal-footer">
            <div>
              {mode === "edit" && roadmap && !confirmDelete ? (
                <button
                  type="button"
                  className="pw-btn pw-btn-ghost pw-btn-sm is-bad-text"
                  onClick={() => setConfirmDelete(true)}
                  aria-disabled={busy || undefined}
                >
                  删除路线图…
                </button>
              ) : null}
            </div>
            <div className="pw-btn-row">
              <button
                type="button"
                className="pw-btn pw-btn-ghost pw-btn-sm"
                aria-disabled={busy || undefined}
                onClick={() => {
                  if (!busy) onClose();
                }}
              >
                取消
              </button>
              <button
                type="submit"
                className="pw-btn pw-btn-primary pw-btn-sm"
                aria-disabled={busy || undefined}
                aria-busy={saving || undefined}
              >
                <span className={`wb-btn-label-stack${saving ? " is-pending" : ""}`}>
                  <span className="wb-btn-label-idle">
                    {mode === "import" ? "导入路线图" : "保存路线图"}
                  </span>
                  {saving && <span className="wb-btn-spinner" aria-hidden="true" />}
                </span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
