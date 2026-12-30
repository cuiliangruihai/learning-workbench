import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  Copy,
  FileUp,
  MessageSquare,
  Pencil,
  Play,
  Plus,
  RefreshCw,
} from "lucide-react";
import { practiceApi } from "../api";
import {
  ROADMAP_STATUS_OPTIONS,
  buildMilestonePrompt,
  buildRoadmapContext,
  matchMilestoneQuestions,
} from "../roadmap";
import type {
  DataSourceMode,
  KnowledgeDoc,
  LearningRoadmap,
  QuestionItem,
  RoadmapInput,
  RoadmapMilestone,
  RoadmapStatus,
} from "../types";
import { LazyRichText } from "./LazyRichText";
import { RoadmapModal, type RoadmapModalMode } from "./RoadmapModal";
import { SubjectGraph } from "./SubjectGraph";
import { SubjectSpotSvg } from "./SubjectSpotSvg";
import type { RemoteNavigationCommand } from "../useRemoteNavigation";

interface RoadmapPanelProps {
  source: DataSourceMode;
  questions: QuestionItem[];
  resetSignal?: number;
  navigationRequest?: RemoteNavigationCommand | null;
  onNavigationHandled?: (id: string) => void;
  onStartMilestone: (milestone: RoadmapMilestone, matched: QuestionItem[]) => void;
  onOpenKnowledge?: (title: string) => void;
  onPrefetchSession?: () => void;
}

type PanelView = "gallery" | "map" | "material";

export const RoadmapPanel: React.FC<RoadmapPanelProps> = ({
  source,
  questions,
  resetSignal = 0,
  navigationRequest,
  onNavigationHandled,
  onStartMilestone,
  onOpenKnowledge,
  onPrefetchSession,
}) => {
  const [roadmaps, setRoadmaps] = useState<LearningRoadmap[]>([]);
  const [view, setView] = useState<PanelView>("gallery");
  const [activeId, setActiveId] = useState<string | null>(null);
  const [selectedMilestoneId, setSelectedMilestoneId] = useState<string | null>(null);
  const [activeDocTab, setActiveDocTab] = useState<string>("__material__");
  const [linkedDoc, setLinkedDoc] = useState<KnowledgeDoc | null>(null);
  const [linkedDocLoading, setLinkedDocLoading] = useState(false);
  const [linkedDocError, setLinkedDocError] = useState<string | null>(null);
  const [editingMaterial, setEditingMaterial] = useState(false);
  const [materialDrafts, setMaterialDrafts] = useState<Record<string, string>>({});
  const [editingNote, setEditingNote] = useState(false);
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [modalMode, setModalMode] = useState<RoadmapModalMode | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const refreshedNavIdRef = React.useRef<string | null>(null);

  const api = practiceApi[source];

  const loadRoadmaps = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listRoadmaps();
      const items = Array.isArray(res.roadmaps) ? res.roadmaps : [];
      setRoadmaps(items);
      setActiveId((prev) =>
        prev && items.some((r) => r.id === prev) ? prev : (items[0]?.id ?? null),
      );
      if (!items.length) setView("gallery");
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载章节失败");
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void loadRoadmaps();
  }, [loadRoadmaps, resetSignal]);

  useEffect(() => {
    if (!navigationRequest) return;
    if (navigationRequest.refresh && refreshedNavIdRef.current !== navigationRequest.id) {
      refreshedNavIdRef.current = navigationRequest.id;
      void loadRoadmaps();
      return;
    }
    if (loading) return;
    const targetRoadmap = navigationRequest.roadmapId
      ? roadmaps.find((r) => r.id === navigationRequest.roadmapId)
      : roadmaps[0];
    if (targetRoadmap) {
      setActiveId(targetRoadmap.id);
      setEditingMaterial(false);
      setEditingNote(false);
      const targetMilestone = navigationRequest.milestoneId
        ? targetRoadmap.milestones.find((m) => m.id === navigationRequest.milestoneId)
        : undefined;
      if (targetMilestone) {
        setSelectedMilestoneId(targetMilestone.id);
        const hasMaterial = Boolean(targetMilestone.material.trim());
        setActiveDocTab(
          !hasMaterial && targetMilestone.knowledgeLinks.length
            ? targetMilestone.knowledgeLinks[0]
            : "__material__",
        );
        setView("material");
      } else if (navigationRequest.roadmapId) {
        setSelectedMilestoneId(null);
        setView("map");
      } else {
        setSelectedMilestoneId(null);
        setView("gallery");
      }
    } else {
      setSelectedMilestoneId(null);
      setView("gallery");
    }
    onNavigationHandled?.(navigationRequest.id);
  }, [navigationRequest, loading, roadmaps, loadRoadmaps, onNavigationHandled]);

  const activeRoadmap = useMemo(
    () => roadmaps.find((r) => r.id === activeId) ?? roadmaps[0] ?? null,
    [roadmaps, activeId],
  );

  const selectedIndex = useMemo(() => {
    if (!activeRoadmap || !selectedMilestoneId) return -1;
    return activeRoadmap.milestones.findIndex((m) => m.id === selectedMilestoneId);
  }, [activeRoadmap, selectedMilestoneId]);

  const selectedMilestone =
    selectedIndex >= 0 && activeRoadmap ? activeRoadmap.milestones[selectedIndex] : null;
  const prevMilestone =
    selectedIndex > 0 && activeRoadmap ? activeRoadmap.milestones[selectedIndex - 1] : null;
  const nextMilestone =
    selectedIndex >= 0 && activeRoadmap && selectedIndex < activeRoadmap.milestones.length - 1
      ? activeRoadmap.milestones[selectedIndex + 1]
      : null;

  useEffect(() => {
    if (view !== "material" || !selectedMilestone) return;
    if (activeDocTab === "__material__") {
      setLinkedDoc(null);
      setLinkedDocError(null);
      setLinkedDocLoading(false);
      return;
    }
    let alive = true;
    setLinkedDocLoading(true);
    setLinkedDocError(null);
    practiceApi
      .getKnowledge(activeDocTab)
      .then((doc) => {
        if (alive) setLinkedDoc(doc);
      })
      .catch((err) => {
        if (!alive) return;
        setLinkedDoc(null);
        setLinkedDocError(err instanceof Error ? err.message : "无法读取对应笔记。");
      })
      .finally(() => {
        if (alive) setLinkedDocLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [view, selectedMilestone, activeDocTab]);

  const milestoneById = useMemo(() => {
    const map = new Map<string, RoadmapMilestone>();
    for (const m of activeRoadmap?.milestones ?? []) map.set(m.id, m);
    return map;
  }, [activeRoadmap]);

  const markCopied = (key: string) => {
    setCopiedKey(key);
    window.setTimeout(() => {
      setCopiedKey((prev) => (prev === key ? null : prev));
    }, 1600);
  };

  const handleCopy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      markCopied(key);
    } catch {
      setError("复制失败，请检查剪贴板权限。");
    }
  };

  const openRoadmap = (id: string) => {
    setActiveId(id);
    setSelectedMilestoneId(null);
    setEditingMaterial(false);
    setEditingNote(false);
    setView("map");
  };

  const openMilestone = (milestone: RoadmapMilestone) => {
    setSelectedMilestoneId(milestone.id);
    setEditingMaterial(false);
    setEditingNote(false);
    const hasMaterial = Boolean(milestone.material.trim());
    setActiveDocTab(
      !hasMaterial && milestone.knowledgeLinks.length
        ? milestone.knowledgeLinks[0]
        : "__material__",
    );
    setView("material");
  };

  const handlePatchMilestone = async (
    milestoneId: string,
    patch: { status?: RoadmapStatus; material?: string; note?: string },
  ) => {
    if (!activeRoadmap) return false;
    const key = `${activeRoadmap.id}:${milestoneId}`;
    setPendingKey(key);
    setError(null);
    try {
      const res = await api.updateMilestone({
        roadmapId: activeRoadmap.id,
        milestoneId,
        ...patch,
      });
      setRoadmaps(res.roadmaps);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "更新失败");
      return false;
    } finally {
      setPendingKey(null);
    }
  };

  const handleSaveRoadmap = async (input: RoadmapInput) => {
    const res = await api.saveRoadmap(input);
    setRoadmaps(res.roadmaps);
    setActiveId(res.roadmap.id);
    setView("map");
    setSelectedMilestoneId(null);
    setEditingMaterial(false);
    setEditingNote(false);
    setError(null);
  };

  const handleDeleteRoadmap = async (id: string) => {
    const res = await api.deleteRoadmap(id);
    setRoadmaps(res.roadmaps);
    setActiveId(res.roadmaps[0]?.id ?? null);
    setSelectedMilestoneId(null);
    setView("gallery");
    setError(null);
  };

  const passedCount = activeRoadmap
    ? activeRoadmap.milestones.filter((m) => m.status === "passed").length
    : 0;
  const activeCount = activeRoadmap
    ? activeRoadmap.milestones.filter((m) => m.status !== "skipped").length
    : 0;
  const selectedKey =
    activeRoadmap && selectedMilestone ? `${activeRoadmap.id}:${selectedMilestone.id}` : "";
  const matched = selectedMilestone ? matchMilestoneQuestions(selectedMilestone, questions) : [];
  const relatedNodes = useMemo(() => {
    if (!activeRoadmap || !selectedMilestone) return [];
    const seen = new Set<string>();
    const out: Array<{ node: RoadmapMilestone; label: string }> = [];
    for (const e of activeRoadmap.edges ?? []) {
      if (e.from === selectedMilestone.id && !seen.has(e.to)) {
        const node = milestoneById.get(e.to);
        if (node) {
          seen.add(e.to);
          out.push({ node, label: e.type === "equivalence" ? "关联" : "后续" });
        }
      } else if (e.to === selectedMilestone.id && !seen.has(e.from)) {
        const node = milestoneById.get(e.from);
        if (node) {
          seen.add(e.from);
          out.push({ node, label: e.type === "equivalence" ? "关联" : "前置" });
        }
      }
    }
    if (out.length === 0) {
      for (const dep of selectedMilestone.dependsOn) {
        const node = milestoneById.get(dep);
        if (node && !seen.has(node.id)) {
          seen.add(node.id);
          out.push({ node, label: "前置" });
        }
      }
    }
    return out;
  }, [activeRoadmap, selectedMilestone, milestoneById]);
  const promptKey = selectedKey ? `prompt:${selectedKey}` : "";

  return (
    <section className="pw-rm-section" aria-label="章节列表" data-testid="practice-roadmap">
      {error ? (
        <div className="pw-rm-error" role="alert">
          <span>{error}</span>
          <button
            type="button"
            className="pw-btn pw-btn-ghost pw-btn-xs"
            onClick={() => void loadRoadmaps()}
          >
            <RefreshCw size={12} />
            <span>重试</span>
          </button>
        </div>
      ) : null}

      <div className="pw-rm-frame">
        {loading && !roadmaps.length ? (
          <div className="pw-rm-empty-inner">
            <span className="pw-muted">加载中…</span>
          </div>
        ) : view === "gallery" || !activeRoadmap ? (
          <div className="pw-rm-gallery-grid" data-testid="roadmap-gallery">
            {roadmaps.map((rm) => {
              const done = rm.milestones.filter((m) => m.status === "passed").length;
              const total = rm.milestones.filter((m) => m.status !== "skipped").length;
              return (
                <button
                  key={rm.id}
                  type="button"
                  className="pw-rm-gallery-card"
                  data-testid={`roadmap-card-${rm.id}`}
                  aria-label={`打开：${rm.title}`}
                  onClick={() => openRoadmap(rm.id)}
                >
                  <span className="pw-rm-gallery-title">{rm.title}</span>
                  <span className="pw-rm-gallery-count">
                    {done}/{total}
                  </span>
                  <SubjectSpotSvg id={rm.id} title={rm.title} />
                </button>
              );
            })}

            <div className="pw-rm-slot-card" aria-label="添加学科">
              <div className="pw-btn-row">
                <button
                  type="button"
                  className="pw-btn pw-btn-ghost pw-btn-xs"
                  onClick={() => setModalMode("import")}
                >
                  <FileUp size={13} />
                  <span>导入</span>
                </button>
                <button
                  type="button"
                  className="pw-btn pw-btn-ghost pw-btn-xs"
                  onClick={() => setModalMode("create")}
                >
                  <Plus size={13} />
                  <span>新建</span>
                </button>
              </div>
            </div>
          </div>
        ) : view === "map" ? (
          <>
            <header className="pw-rm-frame-head">
              <div className="pw-rm-frame-title">
                <button
                  type="button"
                  className="pw-btn pw-btn-ghost pw-btn-xs pw-rm-back-btn"
                  onClick={() => setView("gallery")}
                >
                  <ArrowLeft size={13} />
                  <span>学科</span>
                </button>
                <h2>{activeRoadmap.title}</h2>
                <span className="pw-pill-subtle">
                  {passedCount}/{activeCount} 已过
                </span>
              </div>

              <div className="pw-rm-head-actions">
                <button
                  type="button"
                  className="pw-icon-btn"
                  title="复制上下文"
                  aria-label="复制上下文"
                  onClick={() =>
                    void handleCopy(`rm:${activeRoadmap.id}`, buildRoadmapContext(activeRoadmap))
                  }
                >
                  {copiedKey === `rm:${activeRoadmap.id}` ? (
                    <Check size={14} />
                  ) : (
                    <Copy size={14} />
                  )}
                </button>
                <button
                  type="button"
                  className="pw-icon-btn"
                  title="编辑"
                  aria-label="编辑"
                  onClick={() => setModalMode("edit")}
                >
                  <Pencil size={14} />
                </button>
              </div>
            </header>

            <SubjectGraph roadmap={activeRoadmap} onSelectNode={openMilestone} />
          </>
        ) : selectedMilestone ? (
          <div className="pw-rm-material-view" data-testid="roadmap-material">
            <header className="pw-rm-frame-head">
              <div className="pw-rm-frame-title">
                <button
                  type="button"
                  className="pw-btn pw-btn-ghost pw-btn-xs pw-rm-back-btn"
                  onClick={() => setView("map")}
                >
                  <ArrowLeft size={13} />
                  <span>{activeRoadmap.title}</span>
                </button>
                <h2>{selectedMilestone.title}</h2>
              </div>

              <div className="pw-rm-head-actions">
                <select
                  className={`pw-rm-status-select is-${selectedMilestone.status}`}
                  aria-label={`${selectedMilestone.title}状态`}
                  value={selectedMilestone.status}
                  disabled={pendingKey === selectedKey}
                  onChange={(e) =>
                    void handlePatchMilestone(selectedMilestone.id, {
                      status: e.target.value as RoadmapStatus,
                    })
                  }
                >
                  {ROADMAP_STATUS_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </header>

            {selectedMilestone.question || selectedMilestone.passCriteria ? (
              <div className="pw-rm-mat-summary">
                {selectedMilestone.question ? (
                  <p className="pw-rm-question">{selectedMilestone.question}</p>
                ) : null}
                {selectedMilestone.passCriteria ? (
                  <p className="pw-rm-criteria">
                    <span>过关</span>
                    {selectedMilestone.passCriteria}
                  </p>
                ) : null}
                {relatedNodes.length || selectedMilestone.sources.length ? (
                  <div className="pw-rm-step-meta">
                    {relatedNodes.map(({ node, label }) => (
                      <button
                        key={node.id}
                        type="button"
                        className="pw-rm-link-btn"
                        onClick={() => openMilestone(node)}
                      >
                        <span>
                          {label}：{node.title}
                        </span>
                      </button>
                    ))}
                    {selectedMilestone.sources.length ? (
                      <span>{selectedMilestone.sources.join(" · ")}</span>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}

            {selectedMilestone.knowledgeLinks.length > 0 ? (
              <div className="pw-rm-doc-tabs" role="tablist" aria-label="学习资料切换">
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeDocTab === "__material__"}
                  className={`pw-chip ${activeDocTab === "__material__" ? "is-active" : ""}`}
                  onClick={() => setActiveDocTab("__material__")}
                >
                  学习资料
                </button>
                {selectedMilestone.knowledgeLinks.map((link) => (
                  <button
                    key={link}
                    type="button"
                    role="tab"
                    aria-selected={activeDocTab === link}
                    className={`pw-chip ${activeDocTab === link ? "is-active" : ""}`}
                    onClick={() => setActiveDocTab(link)}
                  >
                    <BookOpen size={12} />
                    <span>{link}</span>
                  </button>
                ))}
              </div>
            ) : null}

            <div className="pw-rm-mat-body">
              {activeDocTab === "__material__" ? (
                editingMaterial ? (
                  <div className="pw-rm-note-editor">
                    <textarea
                      className="pw-textarea pw-rm-code-input"
                      aria-label={`${selectedMilestone.title}学习资料`}
                      rows={10}
                      value={materialDrafts[selectedKey] ?? selectedMilestone.material}
                      onChange={(e) =>
                        setMaterialDrafts((prev) => ({ ...prev, [selectedKey]: e.target.value }))
                      }
                    />
                    <div className="pw-btn-row">
                      <button
                        type="button"
                        className="pw-btn pw-btn-primary pw-btn-xs"
                        disabled={pendingKey === selectedKey}
                        onClick={() =>
                          void handlePatchMilestone(selectedMilestone.id, {
                            material: (
                              materialDrafts[selectedKey] ?? selectedMilestone.material
                            ).trim(),
                          }).then((ok) => {
                            if (ok) setEditingMaterial(false);
                          })
                        }
                      >
                        保存资料
                      </button>
                      <button
                        type="button"
                        className="pw-btn pw-btn-ghost pw-btn-xs"
                        onClick={() => setEditingMaterial(false)}
                      >
                        取消
                      </button>
                    </div>
                  </div>
                ) : selectedMilestone.material ? (
                  <LazyRichText text={selectedMilestone.material} onWikiClick={onOpenKnowledge} />
                ) : (
                  <div className="pw-rm-mat-empty">
                    <span className="pw-muted">暂无学习资料</span>
                    <button
                      type="button"
                      className="pw-btn pw-btn-ghost pw-btn-xs"
                      onClick={() => {
                        setMaterialDrafts((prev) => ({
                          ...prev,
                          [selectedKey]: prev[selectedKey] ?? "",
                        }));
                        setEditingMaterial(true);
                      }}
                    >
                      <Pencil size={12} />
                      <span>添加资料</span>
                    </button>
                  </div>
                )
              ) : linkedDocLoading ? (
                <p className="pw-muted">加载笔记中…</p>
              ) : linkedDocError ? (
                <p className="pw-error-inline" role="alert">
                  {linkedDocError}
                </p>
              ) : linkedDoc ? (
                <LazyRichText text={linkedDoc.content} onWikiClick={onOpenKnowledge} />
              ) : null}
            </div>

            {editingNote ? (
              <div className="pw-rm-note-editor">
                <textarea
                  className="pw-textarea"
                  aria-label={`${selectedMilestone.title}备注`}
                  rows={2}
                  placeholder="备注 / 卡点"
                  value={noteDrafts[selectedKey] ?? selectedMilestone.note}
                  onChange={(e) =>
                    setNoteDrafts((prev) => ({ ...prev, [selectedKey]: e.target.value }))
                  }
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                      void handlePatchMilestone(selectedMilestone.id, {
                        note: (noteDrafts[selectedKey] ?? selectedMilestone.note).trim(),
                      }).then((ok) => {
                        if (ok) setEditingNote(false);
                      });
                    }
                  }}
                />
                <div className="pw-btn-row">
                  <button
                    type="button"
                    className="pw-btn pw-btn-primary pw-btn-xs"
                    disabled={pendingKey === selectedKey}
                    onClick={() =>
                      void handlePatchMilestone(selectedMilestone.id, {
                        note: (noteDrafts[selectedKey] ?? selectedMilestone.note).trim(),
                      }).then((ok) => {
                        if (ok) setEditingNote(false);
                      })
                    }
                  >
                    保存备注
                  </button>
                  <button
                    type="button"
                    className="pw-btn pw-btn-ghost pw-btn-xs"
                    onClick={() => setEditingNote(false)}
                  >
                    取消
                  </button>
                </div>
              </div>
            ) : selectedMilestone.note ? (
              <p className="pw-rm-note-preview">{selectedMilestone.note}</p>
            ) : null}

            <footer className="pw-rm-mat-footer">
              <div className="pw-rm-step-actions">
                {matched.length > 0 ? (
                  <button
                    type="button"
                    className="pw-btn pw-btn-primary pw-btn-xs"
                    onPointerDown={onPrefetchSession}
                    onClick={() => onStartMilestone(selectedMilestone, matched)}
                  >
                    <Play size={12} />
                    <span>开始练习 ({matched.length})</span>
                  </button>
                ) : null}
                <button
                  type="button"
                  className="pw-btn pw-btn-ghost pw-btn-xs"
                  onClick={() =>
                    void handleCopy(
                      promptKey,
                      buildMilestonePrompt(activeRoadmap, selectedMilestone),
                    )
                  }
                >
                  {copiedKey === promptKey ? <Check size={12} /> : <Copy size={12} />}
                  <span>{copiedKey === promptKey ? "已复制" : "出题提示"}</span>
                </button>
                {activeDocTab === "__material__" &&
                !editingMaterial &&
                selectedMilestone.material ? (
                  <button
                    type="button"
                    className="pw-btn pw-btn-ghost pw-btn-xs"
                    onClick={() => {
                      setMaterialDrafts((prev) => ({
                        ...prev,
                        [selectedKey]: prev[selectedKey] ?? selectedMilestone.material,
                      }));
                      setEditingMaterial(true);
                    }}
                  >
                    <Pencil size={12} />
                    <span>编辑资料</span>
                  </button>
                ) : null}
                {activeDocTab !== "__material__" && onOpenKnowledge ? (
                  <button
                    type="button"
                    className="pw-btn pw-btn-ghost pw-btn-xs"
                    onClick={() => onOpenKnowledge(activeDocTab)}
                  >
                    <BookOpen size={12} />
                    <span>打开笔记</span>
                  </button>
                ) : null}
                <button
                  type="button"
                  className="pw-btn pw-btn-ghost pw-btn-xs"
                  onClick={() => {
                    setNoteDrafts((prev) => ({
                      ...prev,
                      [selectedKey]: prev[selectedKey] ?? selectedMilestone.note,
                    }));
                    setEditingNote((v) => !v);
                  }}
                >
                  <MessageSquare size={12} />
                  <span>{selectedMilestone.note ? "编辑备注" : "备注"}</span>
                </button>
              </div>

              <div className="pw-rm-pager">
                {prevMilestone ? (
                  <button
                    type="button"
                    className="pw-btn pw-btn-ghost pw-btn-xs"
                    onClick={() => openMilestone(prevMilestone)}
                  >
                    <ArrowLeft size={12} />
                    <span>{prevMilestone.title}</span>
                  </button>
                ) : null}
                {nextMilestone ? (
                  <button
                    type="button"
                    className="pw-btn pw-btn-ghost pw-btn-xs"
                    onClick={() => openMilestone(nextMilestone)}
                  >
                    <span>{nextMilestone.title}</span>
                    <ArrowRight size={12} />
                  </button>
                ) : null}
              </div>
            </footer>
          </div>
        ) : null}
      </div>

      <RoadmapModal
        mode={modalMode}
        roadmap={activeRoadmap}
        onClose={() => setModalMode(null)}
        onSave={handleSaveRoadmap}
        onDelete={handleDeleteRoadmap}
      />
    </section>
  );
};
