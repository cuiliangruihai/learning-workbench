import React, { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, Plus, Trash2, X } from "lucide-react";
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
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!mode) return;
    setError(null);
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

  useEffect(() => {
    if (!mode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mode, onClose]);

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
    setError(null);
    let payload: RoadmapInput;

    if (mode === "import") {
      try {
        payload = parseRoadmapImport(importText);
      } catch (err) {
        setError(err instanceof Error ? err.message : "格式无效");
        return;
      }
    } else {
      const cleanTitle = title.trim();
      if (!cleanTitle) {
        setError("请填写标题。");
        return;
      }
      const validIds = new Set(milestones.map((m) => m.id));
      const cleanMilestones: RoadmapMilestoneInput[] = [];
      for (const m of milestones) {
        if (!m.title.trim()) {
          setError("请填写所有关口标题。");
          return;
        }
        cleanMilestones.push({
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
        });
      }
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
      setError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!roadmap) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onDelete(roadmap.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "删除失败");
    } finally {
      setSaving(false);
    }
  };

  const heading = mode === "import" ? "导入路线图" : mode === "edit" ? "编辑路线图" : "新建路线图";

  return (
    <div className="pw-modal-backdrop" onClick={onClose}>
      <div
        className="pw-modal pw-rm-modal"
        role="dialog"
        aria-label={heading}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="pw-modal-header">
          <h3>{heading}</h3>
          <button type="button" className="pw-icon-btn" onClick={onClose} aria-label="关闭">
            <X size={18} />
          </button>
        </div>

        <form className="pw-form" onSubmit={handleSubmit}>
          {mode === "import" ? (
            <>
              <div className="pw-rm-import-bar">
                <span className="pw-muted">JSON</span>
                <button
                  type="button"
                  className="pw-btn pw-btn-ghost pw-btn-xs"
                  onClick={() => setImportText(ROADMAP_IMPORT_TEMPLATE)}
                >
                  填入示例
                </button>
              </div>
              <textarea
                className="pw-textarea pw-rm-code-input"
                aria-label="路线图 JSON"
                rows={14}
                value={importText}
                onChange={(e) => setImportText(e.target.value)}
                spellCheck={false}
              />
            </>
          ) : (
            <>
              <label className="pw-field">
                <span>标题</span>
                <input
                  className="pw-input"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  required
                />
              </label>

              <label className="pw-field">
                <span>目标</span>
                <input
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
                  />
                </label>
                <label className="pw-field">
                  <span>一手源（每行一项）</span>
                  <textarea
                    className="pw-textarea"
                    rows={3}
                    value={sourcesText}
                    onChange={(e) => setSourcesText(e.target.value)}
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
                  <Plus size={13} /> 添加关口
                </button>
              </div>

              <div className="pw-rm-editor-list">
                {milestones.map((m, idx) => (
                  <div key={m.id} className="pw-rm-editor-item">
                    <div className="pw-rm-editor-row">
                      <span className="pw-rm-editor-idx">{idx + 1}</span>
                      <input
                        className="pw-input"
                        aria-label={`关口 ${idx + 1} 标题`}
                        placeholder="关口标题"
                        value={m.title}
                        onChange={(e) => updateMilestone(idx, { title: e.target.value })}
                        required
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
                        <ArrowUp size={14} />
                      </button>
                      <button
                        type="button"
                        className="pw-icon-btn"
                        aria-label={`下移关口 ${idx + 1}`}
                        disabled={idx === milestones.length - 1}
                        onClick={() => moveMilestone(idx, 1)}
                      >
                        <ArrowDown size={14} />
                      </button>
                      <button
                        type="button"
                        className="pw-icon-btn"
                        aria-label={`删除关口 ${idx + 1}`}
                        disabled={milestones.length <= 1}
                        onClick={() => removeMilestone(idx)}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                    <input
                      className="pw-input"
                      aria-label={`关口 ${idx + 1} 核心问题`}
                      placeholder="核心问题"
                      value={m.question}
                      onChange={(e) => updateMilestone(idx, { question: e.target.value })}
                    />
                    <input
                      className="pw-input"
                      aria-label={`关口 ${idx + 1} 过关标准`}
                      placeholder="过关标准"
                      value={m.passCriteria}
                      onChange={(e) => updateMilestone(idx, { passCriteria: e.target.value })}
                    />
                    <div className="pw-form-row">
                      <input
                        className="pw-input"
                        aria-label={`关口 ${idx + 1} 关联题组`}
                        placeholder="关联题组（逗号分隔）"
                        value={m.decksText}
                        onChange={(e) => updateMilestone(idx, { decksText: e.target.value })}
                      />
                      <input
                        className="pw-input"
                        aria-label={`关口 ${idx + 1} 来源`}
                        placeholder="来源（逗号分隔）"
                        value={m.sourcesText}
                        onChange={(e) => updateMilestone(idx, { sourcesText: e.target.value })}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}

          {error ? (
            <p className="pw-error-inline" role="alert">
              {error}
            </p>
          ) : null}

          <div className="pw-modal-footer pw-rm-modal-footer">
            <div>
              {mode === "edit" && roadmap ? (
                <button
                  type="button"
                  className="pw-btn pw-btn-ghost pw-btn-sm is-bad-text"
                  onClick={() => void handleDelete()}
                  disabled={saving}
                >
                  {confirmDelete ? "确认删除" : "删除"}
                </button>
              ) : null}
            </div>
            <div className="pw-btn-row">
              <button type="button" className="pw-btn pw-btn-ghost pw-btn-sm" onClick={onClose}>
                取消
              </button>
              <button type="submit" className="pw-btn pw-btn-primary pw-btn-sm" disabled={saving}>
                {saving ? "保存中…" : mode === "import" ? "导入" : "保存"}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
