import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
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
import { handleHorizontalRovingKeyDown, submitOnModEnter } from "@/design-system";
import { formatPracticeError, practiceApi } from "../api";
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
import { MatrixStepDemo } from "./MatrixStepDemo";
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
  const [errorRetryable, setErrorRetryable] = useState(false);
  const [modalMode, setModalMode] = useState<RoadmapModalMode | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const pendingKeyRef = useRef<string | null>(null);
  const refreshedNavIdRef = useRef<string | null>(null);
  const docTabsRef = useRef<HTMLDivElement | null>(null);
  const createBtnRef = useRef<HTMLButtonElement | null>(null);
  const baseId = useId();

  const api = practiceApi[source];

  const loadRoadmaps = useCallback(async () => {
    setLoading(true);
    setError(null);
    setErrorRetryable(false);
    try {
      const res = await api.listRoadmaps();
      const items = Array.isArray(res.roadmaps) ? res.roadmaps : [];
      setRoadmaps(items);
      setActiveId((prev) =>
        prev && items.some((r) => r.id === prev) ? prev : (items[0]?.id ?? null),
      );
      if (!items.length) setView("gallery");
    } catch (err) {
      setError(formatPracticeError(err, "无法加载路线图，检查工作台服务后重试。"));
      setErrorRetryable(true);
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
        setLinkedDocError(
          formatPracticeError(err, `无法读取笔记「${activeDocTab}」，确认笔记存在后重试。`),
        );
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
      setError("无法复制到剪贴板，检查浏览器剪贴板权限后重试。");
      setErrorRetryable(false);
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
    if (pendingKeyRef.current === key) return false;
    pendingKeyRef.current = key;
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
      setError(formatPracticeError(err, "无法保存关口更改，检查工作台服务后重试。"));
      setErrorRetryable(false);
      return false;
    } finally {
      pendingKeyRef.current = null;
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
    <section className="pw-rm-section" aria-label="学习路线图" data-testid="practice-roadmap">
      {error ? (
        <div className="pw-rm-error" role="alert">
          <span>{error}</span>
          {errorRetryable ? (
            <button
              type="button"
              className="pw-btn pw-btn-ghost pw-btn-xs"
              onClick={() => void loadRoadmaps()}
            >
              <RefreshCw size={12} aria-hidden="true" />
              <span>重试</span>
            </button>
          ) : (
            <button
              type="button"
              className="pw-btn pw-btn-ghost pw-btn-xs"
              onClick={() => setError(null)}
            >
              <span>关闭</span>
            </button>
          )}
        </div>
      ) : null}

      <div className="pw-rm-frame">
        {loading && !roadmaps.length ? (
          <div className="pw-rm-empty-inner">
            <span className="pw-muted">正在加载路线图…</span>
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
                  aria-label={`打开路线图「${rm.title}」`}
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

            <div className="pw-rm-slot-card" role="group" aria-label="添加路线图">
              <div className="pw-btn-row">
                <button
                  type="button"
                  className="pw-btn pw-btn-ghost pw-btn-xs"
                  onClick={() => setModalMode("import")}
                >
                  <FileUp size={13} aria-hidden="true" />
                  <span>导入路线图…</span>
                </button>
                <button
                  ref={createBtnRef}
                  type="button"
                  className="pw-btn pw-btn-ghost pw-btn-xs"
                  onClick={() => setModalMode("create")}
                >
                  <Plus size={13} aria-hidden="true" />
                  <span>新建路线图…</span>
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
                  aria-label="返回全部路线图"
                  onClick={() => setView("gallery")}
                >
                  <ArrowLeft size={13} aria-hidden="true" />
                  <span>全部路线图</span>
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
                  title={
                    copiedKey === `rm:${activeRoadmap.id}`
                      ? "已复制路线图上下文"
                      : "复制路线图上下文"
                  }
                  aria-label={
                    copiedKey === `rm:${activeRoadmap.id}`
                      ? "已复制路线图上下文"
                      : "复制路线图上下文"
                  }
                  onClick={() =>
                    void handleCopy(`rm:${activeRoadmap.id}`, buildRoadmapContext(activeRoadmap))
                  }
                >
                  {copiedKey === `rm:${activeRoadmap.id}` ? (
                    <Check size={14} aria-hidden="true" />
                  ) : (
                    <Copy size={14} aria-hidden="true" />
                  )}
                </button>
                <button
                  type="button"
                  className="pw-icon-btn"
                  title="编辑路线图"
                  aria-label="编辑路线图"
                  onClick={() => setModalMode("edit")}
                >
                  <Pencil size={14} aria-hidden="true" />
                </button>
              </div>
            </header>

            <SubjectGraph roadmap={activeRoadmap} onSelectNode={openMilestone} />
          </>
        ) : selectedMilestone ? (
          <div className="pw-rm-material-view" data-testid="roadmap-material">
            <header className="pw-rm-frame-head is-material">
              <div className="pw-rm-frame-title">
                <button
                  type="button"
                  className="pw-btn pw-btn-ghost pw-btn-xs pw-rm-back-btn"
                  aria-label={`返回${activeRoadmap.title}`}
                  onClick={() => setView("map")}
                >
                  <ArrowLeft size={13} aria-hidden="true" />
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

            {selectedMilestone.knowledgeLinks.length > 0 ? (
              <div
                ref={docTabsRef}
                className="pw-rm-doc-tabs"
                role="tablist"
                aria-label="学习资料"
                onKeyDown={(e) => {
                  const tabIds = ["__material__", ...selectedMilestone.knowledgeLinks];
                  handleHorizontalRovingKeyDown(e, docTabsRef.current, '[role="tab"]', (idx) => {
                    const nextTab = tabIds[idx];
                    if (nextTab) setActiveDocTab(nextTab);
                  });
                }}
              >
                <button
                  id={`${baseId}-tab-0`}
                  type="button"
                  role="tab"
                  tabIndex={activeDocTab === "__material__" ? 0 : -1}
                  aria-selected={activeDocTab === "__material__"}
                  aria-controls={`${baseId}-tabpanel`}
                  className={`pw-chip ${activeDocTab === "__material__" ? "is-active" : ""}`}
                  onClick={() => setActiveDocTab("__material__")}
                >
                  学习资料
                </button>
                {selectedMilestone.knowledgeLinks.map((link, linkIdx) => (
                  <button
                    key={link}
                    id={`${baseId}-tab-${linkIdx + 1}`}
                    type="button"
                    role="tab"
                    tabIndex={activeDocTab === link ? 0 : -1}
                    aria-selected={activeDocTab === link}
                    aria-controls={`${baseId}-tabpanel`}
                    className={`pw-chip ${activeDocTab === link ? "is-active" : ""}`}
                    onClick={() => setActiveDocTab(link)}
                  >
                    <BookOpen size={12} aria-hidden="true" />
                    <span>{link}</span>
                  </button>
                ))}
              </div>
            ) : null}

            <div
              id={`${baseId}-tabpanel`}
              role={selectedMilestone.knowledgeLinks.length > 0 ? "tabpanel" : undefined}
              aria-labelledby={
                selectedMilestone.knowledgeLinks.length > 0
                  ? `${baseId}-tab-${
                      activeDocTab === "__material__"
                        ? 0
                        : selectedMilestone.knowledgeLinks.indexOf(activeDocTab) + 1
                    }`
                  : undefined
              }
              className="pw-rm-mat-body"
              lang="zh-CN"
            >
              {activeDocTab === "__material__" ? (
                editingMaterial ? (
                  <form
                    className="pw-rm-note-editor"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handlePatchMilestone(selectedMilestone.id, {
                        material: (
                          materialDrafts[selectedKey] ?? selectedMilestone.material
                        ).trim(),
                      }).then((ok) => {
                        if (ok) setEditingMaterial(false);
                      });
                    }}
                  >
                    <textarea
                      className="pw-textarea pw-rm-code-input"
                      aria-label={`${selectedMilestone.title}学习资料`}
                      rows={10}
                      value={materialDrafts[selectedKey] ?? selectedMilestone.material}
                      onChange={(e) =>
                        setMaterialDrafts((prev) => ({ ...prev, [selectedKey]: e.target.value }))
                      }
                      onKeyDown={submitOnModEnter}
                    />
                    <div className="pw-btn-row">
                      <button
                        type="submit"
                        className="pw-btn pw-btn-primary pw-btn-xs"
                        aria-disabled={pendingKey === selectedKey || undefined}
                      >
                        <span className="wb-btn-label-stack">
                          <span className={pendingKey === selectedKey ? "is-hidden" : undefined}>
                            保存资料
                          </span>
                          {pendingKey === selectedKey ? (
                            <span className="wb-btn-pending">
                              <span className="wb-btn-spinner" aria-hidden="true" />
                              保存中…
                            </span>
                          ) : null}
                        </span>
                      </button>
                      <button
                        type="button"
                        className="pw-btn pw-btn-ghost pw-btn-xs"
                        onClick={() => setEditingMaterial(false)}
                      >
                        取消
                      </button>
                    </div>
                  </form>
                ) : selectedMilestone.material ? (
                  <>
                    {activeRoadmap.id === "linear-algebra" &&
                    selectedMilestone.id === "m-1-1-mul" ? (
                      <MatrixStepDemo />
                    ) : null}
                    <LazyRichText text={selectedMilestone.material} onWikiClick={onOpenKnowledge} />
                  </>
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
                <p className="pw-muted">正在加载笔记…</p>
              ) : linkedDocError ? (
                <p className="pw-error-inline" role="alert">
                  {linkedDocError}
                </p>
              ) : linkedDoc ? (
                <LazyRichText text={linkedDoc.content} onWikiClick={onOpenKnowledge} />
              ) : null}
            </div>

            {selectedMilestone.question ||
            selectedMilestone.passCriteria ||
            relatedNodes.length ||
            selectedMilestone.sources.length ? (
              <div className="pw-rm-mat-meta" lang="zh-CN">
                {selectedMilestone.passCriteria ? (
                  <p className="pw-rm-criteria">
                    <span>过关标准</span>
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
                      <span className="pw-rm-sources">{selectedMilestone.sources.join(" · ")}</span>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}

            {editingNote ? (
              <form
                className="pw-rm-note-editor"
                onSubmit={(e) => {
                  e.preventDefault();
                  void handlePatchMilestone(selectedMilestone.id, {
                    note: (noteDrafts[selectedKey] ?? selectedMilestone.note).trim(),
                  }).then((ok) => {
                    if (ok) setEditingNote(false);
                  });
                }}
              >
                <textarea
                  className="pw-textarea"
                  aria-label={`${selectedMilestone.title}备注`}
                  rows={2}
                  placeholder="备注 / 卡点"
                  value={noteDrafts[selectedKey] ?? selectedMilestone.note}
                  onChange={(e) =>
                    setNoteDrafts((prev) => ({ ...prev, [selectedKey]: e.target.value }))
                  }
                  onKeyDown={submitOnModEnter}
                />
                <div className="pw-btn-row">
                  <button
                    type="submit"
                    className="pw-btn pw-btn-primary pw-btn-xs"
                    aria-disabled={pendingKey === selectedKey || undefined}
                  >
                    <span className="wb-btn-label-stack">
                      <span className={pendingKey === selectedKey ? "is-hidden" : undefined}>
                        保存备注
                      </span>
                      {pendingKey === selectedKey ? (
                        <span className="wb-btn-pending">
                          <span className="wb-btn-spinner" aria-hidden="true" />
                          保存中…
                        </span>
                      ) : null}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="pw-btn pw-btn-ghost pw-btn-xs"
                    onClick={() => setEditingNote(false)}
                  >
                    取消
                  </button>
                </div>
              </form>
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
                    <Play size={12} aria-hidden="true" />
                    <span>开始练习（{matched.length}）</span>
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
                  {copiedKey === promptKey ? (
                    <Check size={12} aria-hidden="true" />
                  ) : (
                    <Copy size={12} aria-hidden="true" />
                  )}
                  <span>{copiedKey === promptKey ? "已复制出题提示" : "复制出题提示"}</span>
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
                  <MessageSquare size={12} aria-hidden="true" />
                  <span>
                    {editingNote ? "收起备注" : selectedMilestone.note ? "编辑备注" : "添加备注"}
                  </span>
                </button>
              </div>

              <div className="pw-rm-pager">
                {prevMilestone ? (
                  <button
                    type="button"
                    className="pw-btn pw-btn-ghost pw-btn-xs"
                    aria-label={`上一关：${prevMilestone.title}`}
                    onClick={() => openMilestone(prevMilestone)}
                  >
                    <ArrowLeft size={12} aria-hidden="true" />
                    <span>{prevMilestone.title}</span>
                  </button>
                ) : null}
                {nextMilestone ? (
                  <button
                    type="button"
                    className="pw-btn pw-btn-ghost pw-btn-xs"
                    aria-label={`下一关：${nextMilestone.title}`}
                    onClick={() => openMilestone(nextMilestone)}
                  >
                    <span>{nextMilestone.title}</span>
                    <ArrowRight size={12} aria-hidden="true" />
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
        fallbackFocusRef={createBtnRef}
        onClose={() => setModalMode(null)}
        onSave={handleSaveRoadmap}
        onDelete={handleDeleteRoadmap}
      />
    </section>
  );
};
