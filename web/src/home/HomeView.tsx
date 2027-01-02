import { LiveIllustration } from "@/illustration/LiveIllustration";
import {
  createDragTiltController,
  restoreFocus,
  useFlipGroup,
  type DragTiltController,
} from "@/design-system";
import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  ArrowLeftRight,
  ArrowRight,
  CalendarPlus,
  ChevronLeft,
  ChevronRight,
  Compass,
  GripVertical,
  Maximize2,
  Minimize2,
  Play,
  Plus,
  RotateCcw,
  Trash2,
} from "lucide-react";
import type { Practice } from "@/practice/usePractice";
import type { TodayTodos } from "./useTodayTodos";
import type { Projects } from "./projects";
import { ProjectLinks } from "./ProjectLinks";
import {
  TimelineAtlas,
  currentMinuteOfDay,
  type ResolvedTimelineItem,
  type TimelineAtlasHandle,
  type TimelineViewState,
} from "./TimelineAtlas";
import {
  TIMELINE_PERIODS,
  computeDropTarget,
  computeTimelineLayout,
  formatMinute,
  periodForMinute,
  timelineItemId,
  type TimelineDropTarget,
  type TimelineNode,
  type TimelinePeriodId,
} from "./timelineLayout";
import { useTimelinePlan } from "./useTimelinePlan";
import "./home.css";

export interface HomeViewProps {
  practice: Pick<Practice, "source" | "loading" | "error" | "switchSource" | "reload">;
  todos: TodayTodos;
  projects: Projects;
  timelineViewRef?: React.RefObject<TimelineViewState | null>;
  onPrefetchPractice?: () => void;
  onPrefetchEnglish?: () => void;
  onStartPractice: (subject?: string) => void;
  onStartToday?: () => void;
  onOpenEnglish: (skillKey?: string) => void;
}

interface ActiveDrag {
  item: ResolvedTimelineItem;
  fromTimeline: boolean;
  sourceEl: HTMLElement | null;
  pointerId: number;
  startX: number;
  startY: number;
  clientX: number;
  clientY: number;
  moved: boolean;
}

interface CachedDragGeometry {
  vpRect: DOMRect;
  worldOffsetLeft: number;
  worldOffsetTop: number;
}

const DRAG_THRESHOLD_PX = 6;
const EDGE_AUTOSCROLL_PX = 48;
const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

function isSameDropTarget(a: TimelineDropTarget | null, b: TimelineDropTarget | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.mode !== b.mode) return false;
  if (a.mode === "main" && b.mode === "main") {
    return a.minuteOfDay === b.minuteOfDay && a.x === b.x;
  }
  if (a.mode === "branch" && b.mode === "branch") {
    return a.parentId === b.parentId && a.branchOrder === b.branchOrder;
  }
  return false;
}

export const HomeView: React.FC<HomeViewProps> = React.memo(function HomeView({
  practice,
  todos,
  projects,
  timelineViewRef,
  onPrefetchPractice,
  onPrefetchEnglish,
  onStartPractice,
  onStartToday,
  onOpenEnglish,
}) {
  const {
    manualTodos,
    subjectItems,
    englishDone,
    progress,
    changeManual,
    toggleSubject,
    toggleEnglish,
  } = todos;
  const [draftTodo, setDraftTodo] = useState("");
  const [todoError, setTodoError] = useState("");
  const [zoom, setZoom] = useState(() => timelineViewRef?.current?.zoom ?? 1);
  const [activePeriod, setActivePeriod] = useState<TimelinePeriodId>(() =>
    periodForMinute(currentMinuteOfDay()),
  );
  const [atlasExpanded, setAtlasExpanded] = useState(false);
  const [activeDrag, setActiveDrag] = useState<ActiveDrag | null>(null);
  const [dropTarget, setDropTarget] = useState<TimelineDropTarget | null>(null);

  const todoInputRef = useRef<HTMLInputElement | null>(null);
  const jumpNowBtnRef = useRef<HTMLButtonElement | null>(null);
  const englishCheckId = useId();
  const todoErrorId = useId();

  const atlasRef = useRef<TimelineAtlasHandle | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const worldRef = useRef<HTMLDivElement | null>(null);
  const manualListRef = useRef<HTMLElement | null>(null);
  const dragGhostRef = useRef<HTMLDivElement | null>(null);
  const dragTiltRef = useRef<DragTiltController | null>(null);
  const activeDragRef = useRef<ActiveDrag | null>(null);
  const dropTargetRef = useRef<TimelineDropTarget | null>(null);
  const dragGeometryRef = useRef<CachedDragGeometry | null>(null);
  const detachDragListenersRef = useRef<(() => void) | null>(null);
  const suppressClickRef = useRef(false);

  const manualTodoOrderKey = manualTodos.map((t) => t.id).join(",");
  useFlipGroup(manualListRef, manualTodoOrderKey, { duration: 240, enterDuration: 280 });

  const timeline = useTimelinePlan(true);
  const { placeOnMain, placeAsBranch, removeNode, pruneInvalid } = timeline;

  const scopeId = practice.source;
  const english = projects.states.english;
  const summary = english?.today?.data;
  const canOpen = Boolean(summary) || english?.availability.status === "available";
  const visibleEnglishSkills = useMemo(
    () => (summary ? summary.skills.filter((skill) => skill.key !== "course") : []),
    [summary],
  );
  const isMock = practice.source === "mock";
  const sourceLabel = isMock ? "模拟演练库" : "真实题库";
  const switchLabel = isMock ? "切换到真实题库" : "切换到模拟演练库";
  const now = new Date();
  const today = `${now.getMonth() + 1}月${now.getDate()}日 ${WEEKDAYS[now.getDay()]}`;

  useEffect(() => {
    const manualIds = new Set(manualTodos.map((t) => t.id));
    pruneInvalid((node) => {
      if (node.ref.kind === "manual") return manualIds.has(node.ref.todoId);
      return true;
    });
  }, [manualTodos, pruneInvalid]);

  const itemsById = useMemo(() => {
    const map = new Map<string, ResolvedTimelineItem>();

    for (const todo of manualTodos) {
      const ref = { kind: "manual" as const, todoId: todo.id };
      const id = timelineItemId(ref);
      map.set(id, {
        id,
        ref,
        title: todo.text,
        tone: "manual",
        done: todo.done,
        onToggleDone: () => changeManual(todo.id, "toggle"),
      });
    }

    for (const subj of subjectItems) {
      const ref = { kind: "subject" as const, scopeId, subject: subj.subject };
      const id = timelineItemId(ref);
      map.set(id, {
        id,
        ref,
        title: subj.subject,
        tone: "subject",
        done: subj.done,
        badge: subj.done ? "已完成" : undefined,
        onToggleDone: () => toggleSubject(subj.subject),
        onOpen: () => onStartPractice(subj.subject),
      });
    }

    if (summary || canOpen) {
      const ref = { kind: "english" as const };
      const id = timelineItemId(ref);
      map.set(id, {
        id,
        ref,
        title: "英语练习",
        tone: "english",
        done: englishDone,
        badge: summary ? `${summary.pending} 项待练` : undefined,
        progress: summary ? { completed: summary.completed, total: summary.total } : undefined,
        onToggleDone: summary ? toggleEnglish : undefined,
        onOpen: canOpen ? () => onOpenEnglish() : undefined,
      });
    }

    for (const skill of visibleEnglishSkills) {
      const ref = { kind: "english-skill" as const, skillKey: skill.key };
      const id = timelineItemId(ref);
      map.set(id, {
        id,
        ref,
        title: `英语 · ${skill.label}`,
        tone: "skill",
        done: skill.count === 0,
        badge: `${skill.count} 项`,
        onOpen: canOpen ? () => onOpenEnglish(skill.key) : undefined,
      });
    }

    return map;
  }, [
    canOpen,
    changeManual,
    englishDone,
    manualTodos,
    onOpenEnglish,
    onStartPractice,
    scopeId,
    subjectItems,
    summary,
    toggleEnglish,
    toggleSubject,
    visibleEnglishSkills,
  ]);

  const visibleNodes = useMemo<TimelineNode[]>(
    () => timeline.nodes.filter((node) => itemsById.has(node.id)),
    [itemsById, timeline.nodes],
  );

  const layout = useMemo(() => computeTimelineLayout(visibleNodes), [visibleNodes]);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;

  const captureDragGeometry = useCallback((): CachedDragGeometry | null => {
    const vp = viewportRef.current;
    if (!vp) return null;
    const vpRect = vp.getBoundingClientRect();
    let worldOffsetLeft = 0;
    let worldOffsetTop = 0;
    const worldEl = worldRef.current;
    if (worldEl) {
      const wRect = worldEl.getBoundingClientRect();
      if (wRect.width > 0 && wRect.height > 0) {
        worldOffsetLeft = wRect.left - vpRect.left + vp.scrollLeft;
        worldOffsetTop = wRect.top - vpRect.top + vp.scrollTop;
      }
    }
    const geometry: CachedDragGeometry = { vpRect, worldOffsetLeft, worldOffsetTop };
    dragGeometryRef.current = geometry;
    return geometry;
  }, []);

  const evaluateDropAt = useCallback(
    (clientX: number, clientY: number, drag: ActiveDrag): TimelineDropTarget | null => {
      const vp = viewportRef.current;
      if (!vp) return null;
      const geom = dragGeometryRef.current ?? captureDragGeometry();
      if (!geom) return null;
      const { vpRect, worldOffsetLeft, worldOffsetTop } = geom;
      const inside =
        clientX >= vpRect.left &&
        clientX <= vpRect.right &&
        clientY >= vpRect.top &&
        clientY <= vpRect.bottom;
      if (!inside) return null;

      const currentZoom = zoomRef.current;
      const worldX = (clientX - vpRect.left + vp.scrollLeft - worldOffsetLeft) / currentZoom;
      const worldY = (clientY - vpRect.top + vp.scrollTop - worldOffsetTop) / currentZoom;
      return computeDropTarget(
        worldX,
        worldY,
        layoutRef.current,
        drag.fromTimeline ? drag.item.id : null,
        currentZoom,
      );
    },
    [captureDragGeometry],
  );

  const stopPendingDrag = useCallback(() => {
    detachDragListenersRef.current?.();
    detachDragListenersRef.current = null;
    dragGeometryRef.current = null;
    activeDragRef.current = null;
    dropTargetRef.current = null;
  }, []);

  useEffect(() => {
    return () => stopPendingDrag();
  }, [stopPendingDrag]);

  const beginDrag = useCallback(
    (e: React.PointerEvent, item: ResolvedTimelineItem, fromTimeline: boolean) => {
      if (e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest("input, a, [data-no-drag='true']")) return;

      stopPendingDrag();
      const nextDrag: ActiveDrag = {
        item,
        fromTimeline,
        sourceEl: e.currentTarget as HTMLElement | null,
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        clientX: e.clientX,
        clientY: e.clientY,
        moved: false,
      };
      suppressClickRef.current = false;
      activeDragRef.current = nextDrag;

      let scrollFrame: number | null = null;
      let scrollDelta = 0;
      const updateDrop = (drag: ActiveDrag) => {
        const next = evaluateDropAt(drag.clientX, drag.clientY, drag);
        if (!isSameDropTarget(dropTargetRef.current, next)) {
          dropTargetRef.current = next;
          setDropTarget(next);
        }
      };
      const scrollAtEdge = () => {
        scrollFrame = null;
        const vp = viewportRef.current;
        const drag = activeDragRef.current;
        if (!vp || !drag?.moved || !scrollDelta) return;
        const before = vp.scrollLeft;
        vp.scrollLeft += scrollDelta;
        if (vp.scrollLeft === before) return;
        updateDrop(drag);
        scrollFrame = window.requestAnimationFrame(scrollAtEdge);
      };
      const syncDrag = (drag: ActiveDrag) => {
        updateDrop(drag);
        const rect = dragGeometryRef.current?.vpRect;
        const { clientX, clientY } = drag;
        scrollDelta = 0;
        if (rect && clientY >= rect.top && clientY <= rect.bottom) {
          if (clientX > rect.left && clientX < rect.left + EDGE_AUTOSCROLL_PX) scrollDelta = -9;
          else if (clientX < rect.right && clientX > rect.right - EDGE_AUTOSCROLL_PX)
            scrollDelta = 9;
        }
        if (scrollDelta && scrollFrame === null) {
          scrollFrame = window.requestAnimationFrame(scrollAtEdge);
        } else if (!scrollDelta && scrollFrame !== null) {
          window.cancelAnimationFrame(scrollFrame);
          scrollFrame = null;
        }
      };

      const handleMove = (moveEvent: PointerEvent) => {
        const current = activeDragRef.current;
        if (!current || moveEvent.pointerId !== current.pointerId) return;
        const dx = moveEvent.clientX - current.startX;
        const dy = moveEvent.clientY - current.startY;
        const moved = current.moved || Math.hypot(dx, dy) >= DRAG_THRESHOLD_PX;
        const updated: ActiveDrag = {
          ...current,
          clientX: moveEvent.clientX,
          clientY: moveEvent.clientY,
          moved,
        };
        activeDragRef.current = updated;

        if (moved) {
          if (!current.moved) {
            captureDragGeometry();
            window.getSelection?.()?.removeAllRanges();
            setActiveDrag(updated);
          } else {
            dragTiltRef.current?.move(moveEvent.clientX, moveEvent.clientY);
          }
          syncDrag(updated);
        }
      };

      const finishDrag = (endEvent: PointerEvent, cancelled: boolean) => {
        const current = activeDragRef.current;
        if (!current || endEvent.pointerId !== current.pointerId) return;

        const finalDrop = cancelled
          ? null
          : current.moved
            ? evaluateDropAt(endEvent.clientX, endEvent.clientY, current)
            : null;

        if (
          current.moved &&
          endEvent.target instanceof Node &&
          current.sourceEl?.contains(endEvent.target)
        ) {
          suppressClickRef.current = true;
          window.setTimeout(() => {
            suppressClickRef.current = false;
          }, 0);
        }

        const wasMoved = current.moved;
        stopPendingDrag();

        if (!cancelled && wasMoved) {
          if (finalDrop) {
            if (finalDrop.mode === "main") {
              placeOnMain(current.item.ref, finalDrop.minuteOfDay);
            } else {
              placeAsBranch(current.item.ref, finalDrop.parentId, finalDrop.branchOrder);
            }
          } else if (current.fromTimeline) {
            removeNode(current.item.id);
          }
        }

        if (wasMoved) {
          setActiveDrag(null);
          setDropTarget(null);
        }
      };

      const handleUp = (upEvent: PointerEvent) => finishDrag(upEvent, false);
      const handleCancel = (cancelEvent: PointerEvent) => finishDrag(cancelEvent, true);
      const handleResize = () => {
        const drag = activeDragRef.current;
        if (!drag?.moved) return;
        captureDragGeometry();
        syncDrag(drag);
      };
      const handleKeyDown = (keyEvent: KeyboardEvent) => {
        if (keyEvent.key === "Escape") {
          const wasMoved = Boolean(activeDragRef.current?.moved);
          stopPendingDrag();
          if (wasMoved) {
            setActiveDrag(null);
            setDropTarget(null);
          }
        }
      };

      window.addEventListener("pointermove", handleMove);
      window.addEventListener("pointerup", handleUp);
      window.addEventListener("pointercancel", handleCancel);
      window.addEventListener("resize", handleResize);
      window.addEventListener("keydown", handleKeyDown);
      detachDragListenersRef.current = () => {
        if (scrollFrame !== null) window.cancelAnimationFrame(scrollFrame);
        window.removeEventListener("pointermove", handleMove);
        window.removeEventListener("pointerup", handleUp);
        window.removeEventListener("pointercancel", handleCancel);
        window.removeEventListener("resize", handleResize);
        window.removeEventListener("keydown", handleKeyDown);
      };
    },
    [captureDragGeometry, evaluateDropAt, placeAsBranch, placeOnMain, removeNode, stopPendingDrag],
  );

  const handleStartNodeDrag = useCallback(
    (e: React.PointerEvent, item: ResolvedTimelineItem) => {
      beginDrag(e, item, true);
    },
    [beginDrag],
  );

  useEffect(() => {
    if (!activeDrag?.moved) {
      dragTiltRef.current?.stop();
      dragTiltRef.current = null;
      return;
    }
    const ctrl = createDragTiltController(() => dragGhostRef.current, {
      maxTiltDeg: 9,
      velocityGain: 0.011,
      pickupScale: 1.045,
    });
    dragTiltRef.current = ctrl;
    const cur = activeDragRef.current;
    if (cur) {
      ctrl.start(cur.clientX, cur.clientY);
    }
    return () => {
      ctrl.stop();
      if (dragTiltRef.current === ctrl) {
        dragTiltRef.current = null;
      }
    };
  }, [activeDrag?.moved]);

  const handleSubmitTodo = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = draftTodo.trim();
    if (!cleaned) {
      setTodoError("输入待办内容后再添加。");
      todoInputRef.current?.focus();
      return;
    }
    setTodoError("");
    todos.addManual(cleaned);
    setDraftTodo("");
  };

  const handleDeleteManualTodo = (id: string, index: number) => {
    todos.changeManual(id, "delete");
    window.requestAnimationFrame(() => {
      const container = manualListRef.current;
      if (!container) return;
      const checkboxes = [
        ...container.querySelectorAll<HTMLInputElement>('.mw-todo-manual input[type="checkbox"]'),
      ];
      const target = checkboxes[Math.min(index, checkboxes.length - 1)];
      restoreFocus(target, todoInputRef.current);
    });
  };

  const handleRemoveTimelineNode = useCallback(
    (id: string) => {
      removeNode(id);
      window.requestAnimationFrame(() => {
        const nextBtn =
          viewportRef.current?.querySelector<HTMLButtonElement>(".mw-atlas-node button");
        restoreFocus(nextBtn, jumpNowBtnRef.current);
      });
    },
    [removeNode],
  );

  const stepPeriod = (delta: -1 | 1) => {
    const idx = TIMELINE_PERIODS.findIndex((p) => p.id === activePeriod);
    const nextIdx = Math.max(0, Math.min(TIMELINE_PERIODS.length - 1, idx + delta));
    if (nextIdx === idx) return;
    atlasRef.current?.jumpToPeriod(TIMELINE_PERIODS[nextIdx].id);
  };

  const renderScheduleChip = (item: ResolvedTimelineItem | undefined) => {
    if (!item) return null;
    const placed = timeline.nodeById.get(item.id);
    if (placed) {
      return (
        <button
          type="button"
          data-no-drag="true"
          className="mw-dock-time-chip"
          aria-label={`定位「${item.title}」（${placed.parentId ? "支线" : formatMinute(placed.minuteOfDay)}）到时间轴`}
          title="定位到时间轴"
          onClick={() => atlasRef.current?.focusNode(item.id)}
        >
          {placed.parentId ? "支线" : formatMinute(placed.minuteOfDay)}
        </button>
      );
    }
    return (
      <button
        type="button"
        data-no-drag="true"
        className="mw-dock-pin-btn"
        aria-label={`将「${item.title}」加入时间轴`}
        title="加入时间轴"
        onClick={() => {
          timeline.quickSchedule(item.ref);
          window.requestAnimationFrame(() => atlasRef.current?.focusNode(item.id));
        }}
      >
        <CalendarPlus size={14} aria-hidden="true" />
      </button>
    );
  };

  const activePeriodIndex = TIMELINE_PERIODS.findIndex((p) => p.id === activePeriod);
  const scheduledCount = layout.nodes.length;
  const draggingItem = activeDrag?.moved ? activeDrag.item : null;
  const englishItem = itemsById.get("english");
  const englishPlaced = timeline.nodeById.get("english");

  return (
    <div
      className={`mw-home${draggingItem ? " is-dragging-todo" : ""}${atlasExpanded ? " is-atlas-expanded" : ""}`}
      data-testid="home-view"
    >
      <div className="mw-home-shell">
        <LiveIllustration />

        {/* Single Unified Top Bar — Title + Fate's Atlas Period Scrubber + Progress */}
        <header className="mw-home-topbar">
          <div className="mw-home-brand">
            <svg
              className="mw-atlas-emblem"
              viewBox="0 0 24 24"
              width="18"
              height="18"
              aria-hidden="true"
            >
              <circle
                cx="12"
                cy="12"
                r="8.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.2"
                opacity="0.55"
              />
              <path d="M5 17L19 7" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
              <polygon points="12,8.4 15.6,12 12,15.6 8.4,12" fill="currentColor" />
            </svg>
            <h1>今日待办</h1>
            <span className="mw-home-date">{today}</span>
          </div>

          <div className="mw-atlas-scrubber" role="group" aria-label="今日时段">
            <button
              type="button"
              className="mw-atlas-step"
              aria-label="上一时段"
              aria-disabled={activePeriodIndex <= 0 || undefined}
              onClick={() => stepPeriod(-1)}
            >
              <ChevronLeft size={14} aria-hidden="true" />
            </button>

            <div className="mw-atlas-periods">
              <div className="mw-atlas-period-buttons">
                {TIMELINE_PERIODS.map((period) => {
                  const selected = period.id === activePeriod;
                  return (
                    <button
                      key={period.id}
                      type="button"
                      aria-pressed={selected}
                      className={`mw-atlas-period-btn${selected ? " is-active" : ""}`}
                      onClick={() => atlasRef.current?.jumpToPeriod(period.id)}
                    >
                      {period.label}
                    </button>
                  );
                })}
              </div>
              <div className="mw-atlas-period-rail" aria-hidden="true">
                <span
                  className="mw-atlas-period-indicator"
                  style={{
                    width: `${100 / TIMELINE_PERIODS.length}%`,
                    transform: `translateX(${Math.max(0, activePeriodIndex) * 100}%)`,
                  }}
                />
              </div>
            </div>

            <button
              type="button"
              className="mw-atlas-step"
              aria-label="下一时段"
              aria-disabled={activePeriodIndex >= TIMELINE_PERIODS.length - 1 || undefined}
              onClick={() => stepPeriod(1)}
            >
              <ChevronRight size={14} aria-hidden="true" />
            </button>
          </div>

          <div className="mw-home-topbar-right">
            {onStartToday && (
              <button
                type="button"
                className="mw-home-start-btn"
                data-testid="home-start-today"
                aria-label="开始今日练习"
                title="开始今日练习"
                disabled={subjectItems.length === 0 && !practice.loading}
                onPointerDown={onPrefetchPractice}
                onClick={onStartToday}
              >
                <Play size={12} fill="currentColor" aria-hidden="true" />
                <span>开始练习</span>
              </button>
            )}
            {scheduledCount > 0 && (
              <span
                className="mw-atlas-count"
                data-testid="timeline-scheduled-count"
                title={`已排入时间轴 ${scheduledCount} 项`}
                aria-label={`已排入时间轴 ${scheduledCount} 项`}
              >
                {scheduledCount}
              </span>
            )}
            {progress.total > 0 && (
              <span
                className="mw-todo-progress"
                aria-label={`今日已完成 ${progress.done} / ${progress.total}`}
              >
                已完成 {progress.done} / {progress.total}
              </span>
            )}
            <button
              ref={jumpNowBtnRef}
              type="button"
              className="mw-atlas-icon-btn"
              aria-label="定位当前时间"
              title="定位当前时间"
              onClick={() => atlasRef.current?.jumpToNow()}
            >
              <Compass size={14} aria-hidden="true" />
            </button>
            {scheduledCount > 0 && (
              <button
                type="button"
                className="mw-atlas-icon-btn"
                aria-label="清空时间轴排程"
                title="清空排程"
                onClick={() => {
                  timeline.clearAll();
                  window.requestAnimationFrame(() => restoreFocus(jumpNowBtnRef.current));
                }}
              >
                <RotateCcw size={13} aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              className="mw-atlas-icon-btn"
              aria-label={atlasExpanded ? "收起时间轴" : "展开时间轴"}
              title={atlasExpanded ? "收起时间轴" : "展开时间轴"}
              onClick={() => setAtlasExpanded((prev) => !prev)}
            >
              {atlasExpanded ? (
                <Minimize2 size={13} aria-hidden="true" />
              ) : (
                <Maximize2 size={13} aria-hidden="true" />
              )}
            </button>
          </div>
        </header>

        {/* Edge-to-Edge Unified Fate's Atlas Horizon Stage */}
        <div className="mw-home-horizon">
          <TimelineAtlas
            ref={atlasRef}
            layout={layout}
            itemsById={itemsById}
            zoom={zoom}
            onZoomChange={setZoom}
            viewportRef={viewportRef}
            worldRef={worldRef}
            viewStateRef={timelineViewRef}
            dropTarget={dropTarget}
            draggingItem={draggingItem}
            draggingNodeId={
              activeDrag?.moved && activeDrag.fromTimeline ? activeDrag.item.id : null
            }
            onActivePeriodChange={setActivePeriod}
            onStartNodeDrag={handleStartNodeDrag}
            onRemoveNode={handleRemoveTimelineNode}
          />
        </div>

        {/* Seamless Flat Bottom Todo Staging Tray (Same Page Surface, Hairline Separated) */}
        <div className="mw-home-tray">
          <div className="mw-home-tray-grid">
            <section ref={manualListRef} className="mw-home-tray-col" aria-label="手动待办">
              <form className="mw-todo-add-form" onSubmit={handleSubmitTodo} noValidate>
                <Plus size={15} aria-hidden="true" />
                <input
                  ref={todoInputRef}
                  type="text"
                  placeholder="添加待办"
                  value={draftTodo}
                  aria-invalid={todoError ? true : undefined}
                  aria-describedby={todoError ? todoErrorId : undefined}
                  onChange={(e) => {
                    const next = e.target.value;
                    setDraftTodo(next);
                    if (todoError && next.trim()) setTodoError("");
                  }}
                  aria-label="添加今日待办"
                />
                <button
                  type="submit"
                  className={`mw-section-cta mw-todo-add-submit${draftTodo.trim() ? "" : " is-idle"}`}
                >
                  添加
                </button>
              </form>
              {todoError && (
                <p id={todoErrorId} className="wb-field-feedback is-error" role="alert">
                  {todoError}
                </p>
              )}
              {manualTodos.map((item, idx) => {
                const resolved = itemsById.get(timelineItemId({ kind: "manual", todoId: item.id }));
                const isScheduled = Boolean(resolved && timeline.nodeById.has(resolved.id));
                return (
                  <div
                    key={item.id}
                    data-flip-id={item.id}
                    className={`mw-todo-row is-draggable${isScheduled ? " is-scheduled" : ""}`}
                    onPointerDown={(e) => resolved && beginDrag(e, resolved, false)}
                  >
                    <GripVertical size={13} className="mw-drag-grip" aria-hidden="true" />
                    <label className="mw-todo-manual">
                      <input
                        type="checkbox"
                        aria-label={`切换待办「${item.text}」状态`}
                        checked={item.done}
                        onChange={() => todos.changeManual(item.id, "toggle")}
                      />
                      <span>{item.text}</span>
                    </label>
                    {renderScheduleChip(resolved)}
                    <button
                      type="button"
                      data-no-drag="true"
                      className="mw-todo-delete"
                      onClick={() => handleDeleteManualTodo(item.id, idx)}
                      aria-label={`删除待办「${item.text}」`}
                      title="删除"
                    >
                      <Trash2 size={14} aria-hidden="true" />
                    </button>
                  </div>
                );
              })}
            </section>

            <section
              className="mw-home-tray-col"
              aria-label="统一练习"
              data-testid="practice-todo-section"
            >
              <div className="mw-todo-section-head">
                <h2>统一练习</h2>
                <button
                  type="button"
                  data-no-drag="true"
                  className="mw-source-toggle"
                  title={isMock ? "模拟演练库不计入今日完成数，切换到真实题库" : switchLabel}
                  aria-label={`${sourceLabel}，${switchLabel}`}
                  onClick={() => practice.switchSource(isMock ? "vault" : "mock")}
                >
                  {sourceLabel}
                  <ArrowLeftRight size={13} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  data-no-drag="true"
                  className="mw-section-cta"
                  onPointerDown={onPrefetchPractice}
                  onClick={() => onStartPractice()}
                  data-testid="home-start-practice"
                >
                  进入练习 <ArrowRight size={14} aria-hidden="true" />
                </button>
              </div>
              {subjectItems.length > 0 ? (
                subjectItems.map((subj) => {
                  const resolved = itemsById.get(
                    timelineItemId({ kind: "subject", scopeId, subject: subj.subject }),
                  );
                  const isScheduled = Boolean(resolved && timeline.nodeById.has(resolved.id));
                  return (
                    <div
                      key={subj.subject}
                      className={`mw-todo-row is-draggable${isScheduled ? " is-scheduled" : ""}${subj.done ? " is-done" : ""}`}
                      onPointerDown={(e) => resolved && beginDrag(e, resolved, false)}
                    >
                      <GripVertical size={13} className="mw-drag-grip" aria-hidden="true" />
                      <label className="mw-todo-check-hit">
                        <input
                          type="checkbox"
                          aria-label={`标记学科「${subj.subject}」已完成`}
                          checked={subj.done}
                          onChange={() => todos.toggleSubject(subj.subject)}
                        />
                      </label>
                      <button
                        type="button"
                        className="mw-todo-row-body"
                        onPointerDown={onPrefetchPractice}
                        onClick={() => {
                          if (suppressClickRef.current) return;
                          onStartPractice(subj.subject);
                        }}
                      >
                        <span className="mw-deck-name">{subj.subject}</span>
                        {subj.done && <span className="mw-deck-status">已完成</span>}
                      </button>
                      {renderScheduleChip(resolved)}
                    </div>
                  );
                })
              ) : practice.loading ? (
                <p>正在加载题库…</p>
              ) : practice.error ? (
                <div className="mw-todo-row">
                  <p>{practice.error}</p>
                  <button
                    type="button"
                    className="mw-section-cta"
                    onClick={() => void practice.reload(true)}
                  >
                    重试
                  </button>
                </div>
              ) : (
                <p>当前题库暂无题目。</p>
              )}
            </section>

            <section
              className="mw-home-tray-col"
              aria-label="英语练习"
              data-testid="english-todo-section"
            >
              <div
                className={`mw-todo-section-head${englishItem ? " is-draggable" : ""}${englishPlaced ? " is-scheduled" : ""}${summary && englishDone ? " is-done" : ""}`}
                onPointerDown={(e) => englishItem && beginDrag(e, englishItem, false)}
              >
                {englishItem && (
                  <GripVertical size={13} className="mw-drag-grip" aria-hidden="true" />
                )}
                {summary && (
                  <label className="mw-todo-check-hit">
                    <input
                      id={englishCheckId}
                      type="checkbox"
                      checked={englishDone}
                      aria-label="标记今日英语练习已完成"
                      onChange={todos.toggleEnglish}
                    />
                  </label>
                )}
                <h2>
                  {summary ? (
                    <label htmlFor={englishCheckId} className="mw-todo-heading-label">
                      英语练习
                    </label>
                  ) : (
                    "英语练习"
                  )}
                </h2>
                {summary && <span>{summary.pending} 项待练</span>}
                {renderScheduleChip(englishItem)}
                {(summary || canOpen) && (
                  <button
                    type="button"
                    data-no-drag="true"
                    className="mw-section-cta"
                    onPointerDown={onPrefetchEnglish}
                    onClick={() => onOpenEnglish()}
                    disabled={!canOpen}
                    data-testid="home-start-english"
                  >
                    {summary?.nextAction ?? "进入英语练习"}{" "}
                    <ArrowRight size={14} aria-hidden="true" />
                  </button>
                )}
              </div>
              {!summary ? (
                <p>
                  {english
                    ? (english.today?.message ?? "今日英语数据暂不可用，刷新重试。")
                    : "正在加载今日任务…"}
                </p>
              ) : (
                <>
                  <div className="mw-english-plan">
                    <span>
                      {summary.total ? `已练 ${summary.completed} / ${summary.total}` : "暂无计划"}
                    </span>
                    <progress
                      aria-label="今日计划完成度"
                      max={summary.total || 1}
                      value={summary.completed}
                    />
                    <span>
                      新 {summary.newCount} · 复习 {summary.reviewCount} · 逾期 {summary.overdue}
                    </span>
                  </div>
                  {visibleEnglishSkills.length > 0 && (
                    <div className="mw-english-skills" role="group" aria-label="英语技能">
                      {visibleEnglishSkills.map((skill) => {
                        const resolvedSkill = itemsById.get(
                          timelineItemId({ kind: "english-skill", skillKey: skill.key }),
                        );
                        const skillScheduled = Boolean(
                          resolvedSkill && timeline.nodeById.has(resolvedSkill.id),
                        );
                        return (
                          <button
                            key={skill.key}
                            disabled={!canOpen}
                            type="button"
                            className={`mw-skill-chip${skillScheduled ? " is-scheduled" : ""}`}
                            onPointerDown={(e) => {
                              onPrefetchEnglish?.();
                              if (resolvedSkill) beginDrag(e, resolvedSkill, false);
                            }}
                            onClick={() => {
                              if (suppressClickRef.current) return;
                              onOpenEnglish(skill.key);
                            }}
                          >
                            <span>{skill.label}</span> {skill.count}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </>
              )}
            </section>
          </div>

          <div className="mw-home-tray-projects">
            <ProjectLinks {...projects} />
          </div>
        </div>
      </div>

      {/* Floating Fate's Atlas Drag Ghost */}
      {draggingItem && activeDrag && (
        <div
          ref={dragGhostRef}
          className={`mw-drag-ghost is-tone-${draggingItem.tone}${activeDrag.fromTimeline && !dropTarget ? " is-removing" : ""}`}
          style={{
            left: 0,
            top: 0,
          }}
          aria-hidden="true"
        >
          <div className="mw-atlas-node-body">
            <span className="mw-atlas-node-time">
              {dropTarget
                ? dropTarget.mode === "main"
                  ? formatMinute(dropTarget.minuteOfDay)
                  : "支线"
                : activeDrag.fromTimeline
                  ? "移出"
                  : "待排"}
            </span>
          </div>
          <div className="mw-atlas-node-ribbon">
            <span className="mw-atlas-diamond" />
            <span className="mw-atlas-node-title">{draggingItem.title}</span>
          </div>
        </div>
      )}
    </div>
  );
});
