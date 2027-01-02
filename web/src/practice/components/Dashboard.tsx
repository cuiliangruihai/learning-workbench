import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  History,
  MoreHorizontal,
  PenTool,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Wifi,
} from "lucide-react";
import {
  handleMenuKeyDown,
  isCoarsePointer,
  restoreFocus,
  useSlidingIndicator,
} from "@/design-system";
import { formatDuration, formatRelativeTime } from "../labels";
import type {
  BootstrapPayload,
  DataSourceMode,
  DeckSummary,
  PracticeSettings,
  PracticeStrategy,
  QuestionItem,
  QuestionType,
} from "../types";
import { interleaveQuestions } from "../drill";
import { buildApproachQueue, buildDeckFsrsQueue, isFsrsPlanned } from "../strategies";
import type { RemoteNavigationCommand } from "../useRemoteNavigation";
import { ProposalInbox } from "./ProposalInbox";

type NavTab = "drill" | "settings";

interface DashboardProps {
  data: BootstrapPayload;
  source: DataSourceMode;
  refreshing: boolean;
  roadmapResetKey?: number;
  initialSubject?: string | null;
  roadmapNavigation?: RemoteNavigationCommand | null;
  onRoadmapNavigationHandled?: (id: string) => void;
  onSwitchSource: (next: DataSourceMode) => void;
  onResetMock: () => void;
  onRefresh: () => void;
  onStartSession: (
    mode: PracticeStrategy,
    label: string,
    questions: QuestionItem[],
    hasFilter?: boolean,
    options?: { skipAutoFsrs?: boolean },
  ) => void;
  onStartApproachDrill?: (questions: QuestionItem[]) => void;
  onOpenCreate: (initialKind?: QuestionType, initialSubject?: string) => void;
  onDeleteDeck?: (sourcePath: string) => Promise<void>;
  onOpenKnowledge?: (title: string) => void;
  onUpdateSettings: (patch: Partial<PracticeSettings>) => void;
  onPrefetchSession?: () => void;
  onPrefetchApproach?: () => void;
}

const ROADMAP_ID_TO_SUBJECT: Record<string, string> = {
  "linear-algebra": "线性代数",
  calculus: "微积分",
  "probability-statistics": "概率论与数理统计",
};

const SCOPE_ENROLLED = "__enrolled__";
const SCOPE_ALL = "__all__";

type DeckStrategyKind = "fsrs" | "mixed" | "once";
type StrategyFilter = "all" | DeckStrategyKind;

function getDeckStrategy(
  deckQuestions: QuestionItem[],
  progress: BootstrapPayload["state"]["progress"],
): { kind: DeckStrategyKind; fsrsPlannedCount: number; totalCount: number; label: string } {
  const totalCount = deckQuestions.length;
  const fsrsPlannedCount = deckQuestions.filter((q) => isFsrsPlanned(q, progress[q.id])).length;
  const kind: DeckStrategyKind =
    totalCount > 0 && fsrsPlannedCount === totalCount
      ? "fsrs"
      : fsrsPlannedCount > 0
        ? "mixed"
        : "once";
  const label =
    kind === "fsrs"
      ? "FSRS"
      : kind === "mixed"
        ? `FSRS ${fsrsPlannedCount}/${totalCount}`
        : "只练一次";
  return { kind, fsrsPlannedCount, totalCount, label };
}

function sortDecks(decks: DeckSummary[]): DeckSummary[] {
  return [...decks].sort((a, b) => {
    const aFsrs = a.dueFsrs + a.newFsrs > 0 ? 1 : 0;
    const bFsrs = b.dueFsrs + b.newFsrs > 0 ? 1 : 0;
    if (aFsrs !== bFsrs) return bFsrs - aFsrs;
    const subCmp = a.subject.localeCompare(b.subject, "zh-CN");
    if (subCmp !== 0) return subCmp;
    return a.deck.localeCompare(b.deck, "zh-CN");
  });
}

export const Dashboard: React.FC<DashboardProps> = ({
  data,
  source,
  refreshing,
  initialSubject,
  roadmapNavigation,
  onRoadmapNavigationHandled,
  onSwitchSource,
  onResetMock,
  onRefresh,
  onStartSession,
  onStartApproachDrill,
  onOpenCreate,
  onDeleteDeck,
  onUpdateSettings,
  onPrefetchSession,
  onPrefetchApproach,
}) => {
  const [tab, setTab] = useState<NavTab>("drill");
  const [scope, setScope] = useState<string>(() => initialSubject || SCOPE_ENROLLED);
  const [strategyFilter, setStrategyFilter] = useState<StrategyFilter>("all");
  const [deckQuery, setDeckQuery] = useState("");
  const [openMenuPath, setOpenMenuPath] = useState<string | null>(null);
  const [confirmDeletePath, setConfirmDeletePath] = useState<string | null>(null);
  const [confirmResetMock, setConfirmResetMock] = useState(false);
  const [deletingPath, setDeletingPath] = useState<string | null>(null);
  const navRef = useRef<HTMLElement | null>(null);
  const sourceSwitchRef = useRef<HTMLDivElement | null>(null);
  const openMenuRef = useRef<HTMLDivElement | null>(null);
  const openMenuListRef = useRef<HTMLDivElement | null>(null);
  const openMenuTriggerRef = useRef<HTMLButtonElement | null>(null);
  const deckListRef = useRef<HTMLDivElement | null>(null);
  const deckSearchInputRef = useRef<HTMLInputElement | null>(null);
  const emptyBrowseBtnRef = useRef<HTMLButtonElement | null>(null);
  const navGlider = useSlidingIndicator(navRef, tab, {
    selector: ".pw-nav-btn[aria-current='page']",
    axis: "x",
  });
  const sourceGlider = useSlidingIndicator(sourceSwitchRef, source, {
    selector: ".pw-source-btn[aria-pressed='true']",
  });

  const subjectsList = useMemo(
    () => (Array.isArray(data.subjects) ? data.subjects : []),
    [data.subjects],
  );
  const questionsList = useMemo(
    () => (Array.isArray(data.questions) ? data.questions : []),
    [data.questions],
  );
  const activeStudyDecks = useMemo(
    () =>
      Array.isArray(data.state.settings.activeStudyDecks)
        ? data.state.settings.activeStudyDecks
        : [],
    [data.state.settings.activeStudyDecks],
  );
  const enrolledSet = useMemo(() => new Set(activeStudyDecks), [activeStudyDecks]);

  const closeMenu = (shouldRestoreFocus = false) => {
    const trigger = openMenuTriggerRef.current;
    setOpenMenuPath(null);
    setConfirmDeletePath(null);
    if (shouldRestoreFocus) {
      window.requestAnimationFrame(() => restoreFocus(trigger, deckSearchInputRef.current));
    }
  };

  useEffect(() => {
    if (!openMenuPath) return;
    const focusMenu = () => {
      const menu = openMenuListRef.current;
      if (!menu) return;
      if (isCoarsePointer()) {
        menu.focus({ preventScroll: true });
      } else {
        const firstItem = menu.querySelector<HTMLElement>('[role="menuitem"]:not([disabled])');
        (firstItem ?? menu).focus({ preventScroll: true });
      }
    };
    const rafId = window.requestAnimationFrame(focusMenu);
    return () => window.cancelAnimationFrame(rafId);
  }, [openMenuPath, confirmDeletePath]);

  useEffect(() => {
    if (!openMenuPath) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (openMenuRef.current && !openMenuRef.current.contains(event.target as Node)) {
        closeMenu(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeMenu(true);
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [openMenuPath]);

  useEffect(() => {
    if (initialSubject) {
      setScope(initialSubject);
      setTab("drill");
    }
    closeMenu();
  }, [initialSubject]);

  useEffect(() => {
    if (!roadmapNavigation) return;
    setTab("drill");
    closeMenu();
    if (roadmapNavigation.roadmapId) {
      const mapped = ROADMAP_ID_TO_SUBJECT[roadmapNavigation.roadmapId];
      const match = subjectsList.find(
        (s) => s.subject === mapped || s.subject === roadmapNavigation.roadmapId,
      );
      setScope(match ? match.subject : SCOPE_ALL);
    } else {
      setScope(SCOPE_ALL);
    }
    setStrategyFilter("all");
    onRoadmapNavigationHandled?.(roadmapNavigation.id);
  }, [roadmapNavigation, subjectsList, onRoadmapNavigationHandled]);

  useEffect(() => {
    if (
      scope !== SCOPE_ENROLLED &&
      scope !== SCOPE_ALL &&
      !subjectsList.some((s) => s.subject === scope)
    ) {
      setScope(SCOPE_ENROLLED);
    }
  }, [subjectsList, scope]);

  const allDecks = useMemo(() => subjectsList.flatMap((s) => s.decks ?? []), [subjectsList]);
  const normalizedQuery = deckQuery.trim().toLowerCase();
  const isSubjectScope = scope !== SCOPE_ENROLLED && scope !== SCOPE_ALL;
  const showSubjectMeta = normalizedQuery.length > 0 || scope === SCOPE_ALL;

  const questionsBySource = useMemo(() => {
    const map = new Map<string, QuestionItem[]>();
    for (const q of questionsList) {
      const list = map.get(q.sourcePath);
      if (list) list.push(q);
      else map.set(q.sourcePath, [q]);
    }
    return map;
  }, [questionsList]);

  const deckStrategies = useMemo(() => {
    const map = new Map<string, ReturnType<typeof getDeckStrategy>>();
    for (const d of allDecks) {
      map.set(
        d.sourcePath,
        getDeckStrategy(questionsBySource.get(d.sourcePath) ?? [], data.state.progress),
      );
    }
    return map;
  }, [allDecks, questionsBySource, data.state.progress]);

  const visibleDecks = useMemo(() => {
    const filtered = allDecks.filter((d) => {
      if (strategyFilter !== "all") {
        const strategy = deckStrategies.get(d.sourcePath);
        if (!strategy || strategy.kind !== strategyFilter) return false;
      }
      if (normalizedQuery) {
        if (isSubjectScope && d.subject !== scope) return false;
        return [d.deck, d.subject, d.sourceTitle, d.sourcePath].some((field) =>
          field.toLowerCase().includes(normalizedQuery),
        );
      }
      if (scope === SCOPE_ENROLLED) return enrolledSet.has(d.sourcePath);
      if (isSubjectScope) return d.subject === scope;
      return true;
    });
    return sortDecks(filtered);
  }, [
    allDecks,
    scope,
    isSubjectScope,
    enrolledSet,
    normalizedQuery,
    strategyFilter,
    deckStrategies,
  ]);

  const visibleApproachQueue = useMemo(() => {
    const visibleQuestions = visibleDecks.flatMap(
      (deck) => questionsBySource.get(deck.sourcePath) ?? [],
    );
    return buildApproachQueue(visibleQuestions);
  }, [questionsBySource, visibleDecks]);

  const toggleDeckInStart = (sourcePath: string) => {
    const next = enrolledSet.has(sourcePath)
      ? activeStudyDecks.filter((p) => p !== sourcePath)
      : [...activeStudyDecks, sourcePath];
    onUpdateSettings({ activeStudyDecks: next });
    closeMenu(true);
  };

  const resetFilters = () => {
    setScope(SCOPE_ENROLLED);
    setStrategyFilter("all");
    setDeckQuery("");
    closeMenu();
  };

  const openCreate = () =>
    tab !== "drill" ? onOpenCreate() : onOpenCreate(undefined, isSubjectScope ? scope : undefined);

  return (
    <div className="pw-shell" data-testid="practice-dashboard">
      <header className="pw-topbar">
        <nav
          ref={navRef}
          className={`pw-nav wb-sliding-track ${navGlider.visible ? "has-glider" : ""}`}
          aria-label="统一练习导航"
        >
          {navGlider.visible && (
            <span
              className={`pw-nav-glider wb-sliding-pill ${navGlider.animated ? "is-animated" : ""}`}
              style={navGlider.style}
              aria-hidden="true"
            />
          )}
          <button
            type="button"
            className="pw-nav-btn"
            aria-current={tab === "drill" ? "page" : undefined}
            onClick={() => setTab("drill")}
          >
            <span>题库</span>
          </button>
          <button
            type="button"
            className="pw-nav-btn"
            aria-current={tab === "settings" ? "page" : undefined}
            onClick={() => setTab("settings")}
          >
            <span>设置</span>
          </button>
        </nav>

        <div className="pw-topbar-actions">
          <div
            ref={sourceSwitchRef}
            className={`pw-source-switch wb-sliding-track ${sourceGlider.visible ? "has-glider" : ""}`}
            role="group"
            aria-label="练习库"
          >
            {sourceGlider.visible && (
              <span
                className={`pw-source-glider wb-sliding-pill ${sourceGlider.animated ? "is-animated" : ""}`}
                style={sourceGlider.style}
                aria-hidden="true"
              />
            )}
            <button
              type="button"
              className="pw-source-btn"
              aria-pressed={source === "mock"}
              onClick={() => {
                resetFilters();
                onSwitchSource("mock");
              }}
            >
              <span>模拟演练库</span>
            </button>
            <button
              type="button"
              className="pw-source-btn"
              aria-pressed={source === "vault"}
              onClick={() => {
                resetFilters();
                onSwitchSource("vault");
              }}
            >
              <span>真实题库</span>
            </button>
          </div>

          {source === "vault" ? (
            <button type="button" className="pw-btn pw-btn-primary pw-btn-sm" onClick={openCreate}>
              <Plus size={15} />
              <span>录入新题</span>
            </button>
          ) : null}
          <button
            type="button"
            className="pw-icon-btn"
            onClick={() => {
              if (!refreshing) onRefresh();
            }}
            title="刷新题库"
            aria-label="刷新题库"
            aria-disabled={refreshing || undefined}
          >
            <RefreshCw size={16} className={refreshing ? "pw-spin" : ""} aria-hidden="true" />
          </button>
        </div>
      </header>

      <main className="pw-main">
        {/* === TAB 1: CALM SINGLE-LEVEL DECK LIST === */}
        {tab === "drill" ? (
          <>
            <ProposalInbox source={source} onCommitted={() => onRefresh()} />

            {questionsList.length === 0 ? (
              <div className="pw-empty-box">
                <p>题库中暂无题目。</p>
                {source === "vault" && (
                  <button
                    type="button"
                    className="pw-btn pw-btn-primary pw-btn-sm"
                    onClick={openCreate}
                  >
                    <Plus size={14} /> 录入第一道题
                  </button>
                )}
              </div>
            ) : null}

            {source === "mock" ? (
              <section className="pw-mock-banner">
                <div className="pw-btn-row">
                  <button
                    type="button"
                    className="pw-btn pw-btn-ghost pw-btn-sm"
                    disabled={!questionsList.length}
                    onPointerDown={onPrefetchSession}
                    onClick={() => {
                      const sample = interleaveQuestions(
                        interleaveQuestions(questionsList, "subject"),
                        "kind",
                      ).slice(0, 6);
                      onStartSession("drill", "题型体验", sample, true);
                    }}
                  >
                    体验 {Math.min(6, questionsList.length)} 题
                  </button>
                  <button
                    type="button"
                    className="pw-btn pw-btn-ghost pw-btn-sm"
                    onClick={() => {
                      if (!refreshing) setConfirmResetMock(true);
                    }}
                    aria-disabled={refreshing || undefined}
                  >
                    重置模拟库…
                  </button>
                </div>
                {confirmResetMock ? (
                  <div className="pw-empty-box" role="alertdialog" aria-label="重置模拟演练库？">
                    <p>
                      <strong>重置模拟演练库？</strong>
                      模拟演练库的练习进度、演草记录、设置和路线图都会清空且无法恢复。
                    </p>
                    <div className="pw-btn-row">
                      <button
                        type="button"
                        className="pw-btn pw-btn-ghost pw-btn-sm"
                        aria-disabled={refreshing || undefined}
                        onClick={() => {
                          if (!refreshing) setConfirmResetMock(false);
                        }}
                      >
                        保留数据
                      </button>
                      <button
                        type="button"
                        className="pw-btn pw-btn-primary pw-btn-sm"
                        aria-disabled={refreshing || undefined}
                        onClick={() => {
                          if (refreshing) return;
                          setConfirmResetMock(false);
                          onResetMock();
                        }}
                      >
                        重置模拟库
                      </button>
                    </div>
                  </div>
                ) : null}
              </section>
            ) : null}

            {allDecks.length > 0 ? (
              <section className="pw-calm-section" aria-label="题库" data-testid="practice-bank">
                <header className="pw-calm-toolbar">
                  <h2>题库</h2>

                  <div className="pw-calm-controls">
                    <select
                      className="pw-calm-select"
                      aria-label="筛选范围"
                      value={scope}
                      onChange={(e) => {
                        setScope(e.target.value);
                        closeMenu();
                      }}
                    >
                      <option value={SCOPE_ENROLLED}>已加入「开始」</option>
                      <option value={SCOPE_ALL}>全部题组</option>
                      {subjectsList.map((s) => (
                        <option key={s.subject} value={s.subject}>
                          {s.subject}
                        </option>
                      ))}
                    </select>

                    <select
                      className="pw-calm-select"
                      aria-label="筛选策略"
                      value={strategyFilter}
                      onChange={(e) => {
                        setStrategyFilter(e.target.value as StrategyFilter);
                        closeMenu();
                      }}
                    >
                      <option value="all">全部策略</option>
                      <option value="fsrs">FSRS</option>
                      <option value="mixed">混合</option>
                      <option value="once">只练一次</option>
                    </select>

                    <label className="pw-calm-search">
                      <Search size={13} aria-hidden="true" />
                      <input
                        ref={deckSearchInputRef}
                        type="search"
                        placeholder="搜索题组"
                        aria-label="搜索题组"
                        value={deckQuery}
                        onChange={(e) => {
                          setDeckQuery(e.target.value);
                          closeMenu();
                        }}
                      />
                    </label>

                    {onStartApproachDrill && visibleApproachQueue.length > 0 ? (
                      <button
                        type="button"
                        className="pw-btn pw-btn-ghost pw-btn-sm"
                        data-testid="approach-drill-trigger"
                        onPointerDown={onPrefetchApproach}
                        onClick={() => onStartApproachDrill(visibleApproachQueue)}
                      >
                        思路快练（{visibleApproachQueue.length}）
                      </button>
                    ) : null}
                  </div>
                </header>

                <div className="pw-calm-list" ref={deckListRef} data-testid="practice-decks">
                  {visibleDecks.length === 0 ? (
                    scope === SCOPE_ENROLLED && !normalizedQuery && strategyFilter === "all" ? (
                      <div className="pw-calm-empty">
                        <p>还没有题组加入「开始」。</p>
                        <button
                          ref={emptyBrowseBtnRef}
                          type="button"
                          className="pw-calm-link-btn"
                          onClick={() => {
                            setScope(SCOPE_ALL);
                            closeMenu();
                          }}
                        >
                          查看全部题组
                        </button>
                      </div>
                    ) : (
                      <p className="pw-calm-empty-text">没有匹配的题组</p>
                    )
                  ) : (
                    visibleDecks.map((deck, deckIdx) => {
                      const deckQuestions = questionsBySource.get(deck.sourcePath) ?? [];
                      const deckApproachQueue = buildApproachQueue(deckQuestions);
                      const fsrsQueue = buildDeckFsrsQueue(
                        questionsList,
                        data.state.progress,
                        deck.sourcePath,
                      );
                      const isEnrolled = enrolledSet.has(deck.sourcePath);
                      const isMenuOpen = openMenuPath === deck.sourcePath;
                      const isConfirming = confirmDeletePath === deck.sourcePath;
                      const isDeleting = deletingPath === deck.sourcePath;
                      const {
                        kind: strategyKind,
                        fsrsPlannedCount,
                        label: strategyLabel,
                      } = deckStrategies.get(deck.sourcePath) ??
                      getDeckStrategy(deckQuestions, data.state.progress);

                      return (
                        <div
                          key={deck.sourcePath}
                          className={`pw-calm-row ${isMenuOpen ? "is-menu-open" : ""}`}
                          data-enrolled={isEnrolled ? "true" : "false"}
                          data-strategy={strategyKind}
                        >
                          <button
                            type="button"
                            className="pw-calm-row-main"
                            data-deck-path={deck.sourcePath}
                            disabled={deckQuestions.length === 0}
                            onPointerDown={onPrefetchSession}
                            onClick={() =>
                              onStartSession(
                                "drill",
                                `${deck.subject} · ${deck.deck}`,
                                deckQuestions,
                                true,
                                { skipAutoFsrs: true },
                              )
                            }
                          >
                            <span className="pw-calm-row-title">{deck.deck}</span>
                            <span className="pw-calm-row-meta">
                              {showSubjectMeta ? (
                                <span className="pw-calm-row-subject">{deck.subject}</span>
                              ) : null}
                              <span
                                className={`pw-calm-strategy is-${strategyKind}`}
                                title={
                                  strategyKind === "fsrs"
                                    ? "长期记忆（FSRS 调度）"
                                    : strategyKind === "mixed"
                                      ? `混合：${fsrsPlannedCount} 题在 FSRS，${deckQuestions.length - fsrsPlannedCount} 题只练一次`
                                      : "只练一次（不进入 FSRS）"
                                }
                              >
                                {strategyLabel}
                              </span>
                              <span className="pw-calm-row-count">{deck.total} 题</span>
                            </span>
                          </button>

                          <div
                            className="pw-calm-menu-wrap"
                            ref={isMenuOpen ? openMenuRef : undefined}
                          >
                            <button
                              ref={isMenuOpen ? openMenuTriggerRef : undefined}
                              type="button"
                              className="pw-calm-more-btn"
                              aria-label={`更多操作：${deck.deck}`}
                              aria-haspopup="menu"
                              aria-expanded={isMenuOpen}
                              onClick={(e) => {
                                if (isMenuOpen) {
                                  closeMenu(true);
                                } else {
                                  openMenuTriggerRef.current = e.currentTarget;
                                  setOpenMenuPath(deck.sourcePath);
                                  setConfirmDeletePath(null);
                                }
                              }}
                            >
                              <MoreHorizontal size={16} aria-hidden="true" />
                            </button>

                            {isMenuOpen ? (
                              <div
                                ref={openMenuListRef}
                                className="pw-calm-menu"
                                role="menu"
                                tabIndex={-1}
                                aria-label={deck.deck}
                                onKeyDown={(e) =>
                                  handleMenuKeyDown(e, openMenuListRef.current, () =>
                                    closeMenu(true),
                                  )
                                }
                              >
                                {isConfirming && source === "vault" && onDeleteDeck ? (
                                  <>
                                    <button
                                      type="button"
                                      role="menuitem"
                                      className="pw-calm-menu-item is-danger"
                                      aria-disabled={isDeleting || undefined}
                                      onClick={() => {
                                        if (deletingPath) return;
                                        const fallbackDeck =
                                          visibleDecks[deckIdx + 1]?.sourcePath ??
                                          visibleDecks[deckIdx - 1]?.sourcePath ??
                                          null;
                                        setDeletingPath(deck.sourcePath);
                                        let deletedOk = false;
                                        void onDeleteDeck(deck.sourcePath)
                                          .then(() => {
                                            deletedOk = true;
                                          })
                                          .catch(() => {})
                                          .finally(() => {
                                            setDeletingPath((cur) =>
                                              cur === deck.sourcePath ? null : cur,
                                            );
                                            setConfirmDeletePath((cur) =>
                                              cur === deck.sourcePath ? null : cur,
                                            );
                                            setOpenMenuPath((cur) =>
                                              cur === deck.sourcePath ? null : cur,
                                            );
                                            window.requestAnimationFrame(() => {
                                              if (deletedOk) {
                                                const neighbor = fallbackDeck
                                                  ? deckListRef.current?.querySelector<HTMLElement>(
                                                      `.pw-calm-row-main[data-deck-path="${CSS.escape(fallbackDeck)}"]`,
                                                    )
                                                  : null;
                                                restoreFocus(
                                                  neighbor ?? emptyBrowseBtnRef.current,
                                                  deckSearchInputRef.current,
                                                );
                                              } else {
                                                restoreFocus(
                                                  openMenuTriggerRef.current,
                                                  deckSearchInputRef.current,
                                                );
                                              }
                                            });
                                          });
                                      }}
                                    >
                                      <span className="wb-btn-label-stack">
                                        <span className={isDeleting ? "is-hidden" : undefined}>
                                          移入回收站
                                        </span>
                                        {isDeleting ? (
                                          <span className="wb-btn-pending">
                                            <span className="wb-btn-spinner" aria-hidden="true" />
                                            移入中…
                                          </span>
                                        ) : null}
                                      </span>
                                    </button>
                                    <button
                                      type="button"
                                      role="menuitem"
                                      className="pw-calm-menu-item"
                                      aria-disabled={isDeleting || undefined}
                                      onClick={() => {
                                        if (!isDeleting) setConfirmDeletePath(null);
                                      }}
                                    >
                                      保留题组
                                    </button>
                                  </>
                                ) : (
                                  <>
                                    {fsrsQueue.length > 0 ? (
                                      <button
                                        type="button"
                                        role="menuitem"
                                        className="pw-calm-menu-item"
                                        onPointerDown={onPrefetchSession}
                                        onClick={() => {
                                          closeMenu();
                                          onStartSession(
                                            "fsrs",
                                            `${deck.subject} · ${deck.deck}`,
                                            fsrsQueue,
                                            true,
                                            { skipAutoFsrs: false },
                                          );
                                        }}
                                      >
                                        开始 FSRS 复习（{fsrsQueue.length}）
                                      </button>
                                    ) : null}
                                    {onStartApproachDrill && deckApproachQueue.length > 0 ? (
                                      <button
                                        type="button"
                                        role="menuitem"
                                        className="pw-calm-menu-item"
                                        onPointerDown={onPrefetchApproach}
                                        onClick={() => {
                                          closeMenu();
                                          onStartApproachDrill(deckApproachQueue);
                                        }}
                                      >
                                        思路快练（{deckApproachQueue.length}）
                                      </button>
                                    ) : null}
                                    <button
                                      type="button"
                                      role="menuitem"
                                      className="pw-calm-menu-item"
                                      onClick={() => toggleDeckInStart(deck.sourcePath)}
                                    >
                                      {isEnrolled ? "移出「开始」" : "加入「开始」"}
                                    </button>
                                    {source === "vault" && onDeleteDeck ? (
                                      <>
                                        <div className="pw-calm-menu-sep" role="separator" />
                                        <button
                                          type="button"
                                          role="menuitem"
                                          className="pw-calm-menu-item is-danger"
                                          onClick={() => setConfirmDeletePath(deck.sourcePath)}
                                        >
                                          移入回收站…
                                        </button>
                                      </>
                                    ) : null}
                                  </>
                                )}
                              </div>
                            ) : null}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </section>
            ) : null}
          </>
        ) : null}

        {/* === TAB 2: HISTORY & SETTINGS === */}
        {tab === "settings" ? (
          <section className="pw-settings-grid">
            <div className="pw-card">
              <div className="pw-card-subhead">
                <h3>
                  <Settings size={16} /> 练习规则与显示设置
                </h3>
              </div>

              <div className="pw-setting-rows">
                <label className="pw-setting-row">
                  <div>
                    <strong>错题自动加入 FSRS</strong>
                  </div>
                  <input
                    type="checkbox"
                    checked={data.state.settings.autoEnqueueMistakes}
                    onChange={(e) => onUpdateSettings({ autoEnqueueMistakes: e.target.checked })}
                  />
                </label>

                <label className="pw-setting-row">
                  <div>
                    <strong>显示题目来源标签</strong>
                  </div>
                  <input
                    type="checkbox"
                    checked={data.state.settings.showSourceBadge}
                    onChange={(e) => onUpdateSettings({ showSourceBadge: e.target.checked })}
                  />
                </label>

                <div className="pw-setting-row">
                  <div>
                    <strong>FSRS 评分按钮档位</strong>
                  </div>
                  <div className="pw-pill-row" role="group" aria-label="FSRS 评分按钮档位">
                    <button
                      type="button"
                      className={`pw-chip ${data.state.settings.ratingMode === "two" ? "is-active" : ""}`}
                      aria-pressed={data.state.settings.ratingMode === "two"}
                      onClick={() => onUpdateSettings({ ratingMode: "two" })}
                    >
                      两档
                    </button>
                    <button
                      type="button"
                      className={`pw-chip ${data.state.settings.ratingMode === "four" ? "is-active" : ""}`}
                      aria-pressed={data.state.settings.ratingMode === "four"}
                      onClick={() => onUpdateSettings({ ratingMode: "four" })}
                    >
                      四档
                    </button>
                  </div>
                </div>
              </div>
            </div>

            <div className="pw-card">
              <div className="pw-card-subhead">
                <h3>
                  <PenTool size={16} /> 数位板与书写习惯
                </h3>
              </div>

              <div className="pw-setting-rows">
                <div className="pw-setting-row">
                  <div>
                    <strong>演草纸位置</strong>
                  </div>
                  <div className="pw-pill-row" role="group" aria-label="演草纸位置">
                    <button
                      type="button"
                      className={`pw-chip ${(data.state.settings.handedness ?? "right") === "right" ? "is-active" : ""}`}
                      aria-pressed={(data.state.settings.handedness ?? "right") === "right"}
                      onClick={() => onUpdateSettings({ handedness: "right" })}
                    >
                      右手
                    </button>
                    <button
                      type="button"
                      className={`pw-chip ${data.state.settings.handedness === "left" ? "is-active" : ""}`}
                      aria-pressed={data.state.settings.handedness === "left"}
                      onClick={() => onUpdateSettings({ handedness: "left" })}
                    >
                      左手
                    </button>
                  </div>
                </div>

                <div className="pw-setting-row">
                  <div>
                    <strong>防误触与输入模式</strong>
                  </div>
                  <div className="pw-pill-row" role="group" aria-label="防误触与输入模式">
                    {(
                      [
                        ["auto", "自动"],
                        ["pen-only", "仅笔"],
                        ["all", "全部"],
                      ] as const
                    ).map(([val, label]) => (
                      <button
                        key={val}
                        type="button"
                        className={`pw-chip ${(data.state.settings.penOnlyMode ?? "auto") === val ? "is-active" : ""}`}
                        aria-pressed={(data.state.settings.penOnlyMode ?? "auto") === val}
                        onClick={() => onUpdateSettings({ penOnlyMode: val })}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="pw-setting-row">
                  <div>
                    <strong>手写笔侧键功能</strong>
                  </div>
                  <div className="pw-pill-row" role="group" aria-label="手写笔侧键功能">
                    <button
                      type="button"
                      className={`pw-chip ${(data.state.settings.barrelAction ?? "eraser") === "eraser" ? "is-active" : ""}`}
                      aria-pressed={(data.state.settings.barrelAction ?? "eraser") === "eraser"}
                      onClick={() => onUpdateSettings({ barrelAction: "eraser" })}
                    >
                      橡皮
                    </button>
                    <button
                      type="button"
                      className={`pw-chip ${data.state.settings.barrelAction === "pan" ? "is-active" : ""}`}
                      aria-pressed={data.state.settings.barrelAction === "pan"}
                      onClick={() => onUpdateSettings({ barrelAction: "pan" })}
                    >
                      平移
                    </button>
                  </div>
                </div>

                <div className="pw-setting-row">
                  <div>
                    <strong>笔迹防抖</strong>
                  </div>
                  <div className="pw-pill-row" role="group" aria-label="笔迹防抖">
                    {(
                      [
                        ["off", "关闭"],
                        ["light", "轻度"],
                        ["smooth", "加强"],
                      ] as const
                    ).map(([val, label]) => (
                      <button
                        key={val}
                        type="button"
                        className={`pw-chip ${(data.state.settings.inkStabilizer ?? "smooth") === val ? "is-active" : ""}`}
                        aria-pressed={(data.state.settings.inkStabilizer ?? "smooth") === val}
                        onClick={() => onUpdateSettings({ inkStabilizer: val })}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="pw-setting-row">
                  <div>
                    <strong>演草纸大小</strong>
                  </div>
                  <div className="pw-pill-row" role="group" aria-label="演草纸大小">
                    <button
                      type="button"
                      className={`pw-chip ${(data.state.settings.inkSheetMode ?? "fit") === "fit" ? "is-active" : ""}`}
                      aria-pressed={(data.state.settings.inkSheetMode ?? "fit") === "fit"}
                      onClick={() => onUpdateSettings({ inkSheetMode: "fit" })}
                    >
                      铺满书写区
                    </button>
                    <button
                      type="button"
                      className={`pw-chip ${data.state.settings.inkSheetMode === "physical" ? "is-active" : ""}`}
                      aria-pressed={data.state.settings.inkSheetMode === "physical"}
                      onClick={() => onUpdateSettings({ inkSheetMode: "physical" })}
                    >
                      1:1 实体尺寸
                    </button>
                  </div>
                </div>

                <div className="pw-setting-row">
                  <div>
                    <strong>数位板摆放方向</strong>
                  </div>
                  <div className="pw-pill-row" role="group" aria-label="数位板摆放方向">
                    <button
                      type="button"
                      className={`pw-chip ${(data.state.settings.tabletOrientation ?? "landscape") === "landscape" ? "is-active" : ""}`}
                      aria-pressed={
                        (data.state.settings.tabletOrientation ?? "landscape") === "landscape"
                      }
                      onClick={() => onUpdateSettings({ tabletOrientation: "landscape" })}
                    >
                      横放
                    </button>
                    <button
                      type="button"
                      className={`pw-chip ${data.state.settings.tabletOrientation === "portrait" && (data.state.settings.tabletPortraitRotation ?? 90) === 90 ? "is-active" : ""}`}
                      aria-pressed={
                        data.state.settings.tabletOrientation === "portrait" &&
                        (data.state.settings.tabletPortraitRotation ?? 90) === 90
                      }
                      onClick={() =>
                        onUpdateSettings({
                          tabletOrientation: "portrait",
                          tabletPortraitRotation: 90,
                        })
                      }
                    >
                      竖放 · 线朝上
                    </button>
                    <button
                      type="button"
                      className={`pw-chip ${data.state.settings.tabletOrientation === "portrait" && data.state.settings.tabletPortraitRotation === 270 ? "is-active" : ""}`}
                      aria-pressed={
                        data.state.settings.tabletOrientation === "portrait" &&
                        data.state.settings.tabletPortraitRotation === 270
                      }
                      onClick={() =>
                        onUpdateSettings({
                          tabletOrientation: "portrait",
                          tabletPortraitRotation: 270,
                        })
                      }
                    >
                      竖放 · 线朝下
                    </button>
                  </div>
                </div>

                <div className="pw-setting-row">
                  <div>
                    <strong>数位板自动锁定到演草纸</strong>
                  </div>
                  <div className="pw-pill-row" role="group" aria-label="数位板自动锁定到演草纸">
                    <button
                      type="button"
                      className={`pw-chip ${(data.state.settings.otdAutoLock ?? true) ? "is-active" : ""}`}
                      aria-pressed={data.state.settings.otdAutoLock ?? true}
                      onClick={() => onUpdateSettings({ otdAutoLock: true })}
                    >
                      开启
                    </button>
                    <button
                      type="button"
                      className={`pw-chip ${data.state.settings.otdAutoLock === false ? "is-active" : ""}`}
                      aria-pressed={data.state.settings.otdAutoLock === false}
                      onClick={() => onUpdateSettings({ otdAutoLock: false })}
                    >
                      关闭
                    </button>
                  </div>
                </div>

                <div className="pw-setting-row">
                  <div>
                    <strong>默认演草纸样式</strong>
                  </div>
                  <div className="pw-pill-row" role="group" aria-label="默认演草纸样式">
                    {(
                      [
                        ["dot", "点阵"],
                        ["grid", "方格"],
                        ["ruled", "横线"],
                        ["blank", "空白"],
                      ] as const
                    ).map(([val, label]) => (
                      <button
                        key={val}
                        type="button"
                        className={`pw-chip ${(data.state.settings.defaultPaper ?? "dot") === val ? "is-active" : ""}`}
                        aria-pressed={(data.state.settings.defaultPaper ?? "dot") === val}
                        onClick={() => onUpdateSettings({ defaultPaper: val })}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <label className="pw-setting-row">
                  <div>
                    <strong>纸面显示题干</strong>
                  </div>
                  <input
                    type="checkbox"
                    checked={data.state.settings.inkStemOnPaper ?? true}
                    onChange={(e) => onUpdateSettings({ inkStemOnPaper: e.target.checked })}
                  />
                </label>
              </div>
            </div>

            <div className="pw-card">
              <div className="pw-card-subhead">
                <h3>
                  <Wifi size={16} /> 数据位置与 iPad / 局域网访问
                </h3>
              </div>
              <div className="pw-info-kv">
                <div>
                  <span>题库目录</span>
                  <code>{data.server.vaultDir}/check</code>
                </div>
                <div>
                  <span>状态文件</span>
                  <code>{data.server.statePath}</code>
                </div>
                <div>
                  <span>本机地址</span>
                  <code>
                    http://{data.server.host}:{data.server.port}
                  </code>
                </div>
                <div>
                  <span>局域网 / iPad 地址</span>
                  {data.server.lanUrls.length > 0 ? (
                    <code>{data.server.lanUrls.join("  /  ")}</code>
                  ) : (
                    <code>仅本机</code>
                  )}
                </div>
              </div>
            </div>

            <div className="pw-card pw-span-2">
              <div className="pw-card-subhead">
                <h3>
                  <History size={16} /> 最近练习记录
                </h3>
              </div>
              {data.state.sessions.length === 0 ? (
                <p className="pw-muted">暂无记录</p>
              ) : (
                <div className="pw-list-rows">
                  {data.state.sessions.slice(0, 15).map((s) => {
                    const acc = s.total ? Math.round((s.correct / s.total) * 100) : 0;
                    return (
                      <div key={s.id} className="pw-list-row">
                        <div className="pw-list-row-main">
                          <span className={`pw-mode-tag is-${s.mode}`}>
                            {s.mode === "fsrs" ? "FSRS" : "练习"}
                          </span>
                          <strong>{s.label}</strong>
                          <span className="pw-muted">
                            {formatRelativeTime(s.timestamp)} / {formatDuration(s.durationMs)}
                          </span>
                        </div>
                        <div className="pw-pill-row">
                          <span className="pw-pill-good">对 {s.correct}</span>
                          {s.partial > 0 ? (
                            <span className="pw-pill-warn">部分 {s.partial}</span>
                          ) : null}
                          {s.wrong > 0 ? <span className="pw-pill-bad">错 {s.wrong}</span> : null}
                          <span className="pw-pill-subtle">{acc}%</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        ) : null}
      </main>
    </div>
  );
};
