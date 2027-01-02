import React, {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ArrowUpRight, Check, Minus, Plus, X } from "lucide-react";
import { prefersReducedMotion, useFlipGroup } from "@/design-system";
import {
  BRANCH_TRUNK_OFFSET_X,
  EMPTY_GHOST_MINUTES,
  MAIN_TRACK_Y,
  MAX_ZOOM,
  MIN_ZOOM,
  NODE_HEIGHT,
  NODE_WIDTH,
  TIMELINE_END_MINUTE,
  TIMELINE_PADDING_LEFT,
  TIMELINE_PERIODS,
  TIMELINE_START_MINUTE,
  buildBranchPath,
  formatMinute,
  minuteToX,
  periodForMinute,
  xToMinute,
  type TimelineDropTarget,
  type TimelineItemRef,
  type TimelineLayout,
  type TimelinePeriodId,
} from "./timelineLayout";
import { watchVisibleMinute } from "./visibleMinute";
import "./timeline.css";

export type TimelineTone = "manual" | "subject" | "english" | "skill";

export interface ResolvedTimelineItem {
  id: string;
  ref: TimelineItemRef;
  title: string;
  tone: TimelineTone;
  done: boolean;
  badge?: string;
  progress?: { completed: number; total: number };
  onToggleDone?: () => void;
  onOpen?: () => void;
}

export interface TimelineViewState {
  scrollLeft: number;
  scrollTop: number;
  zoom: number;
}

export interface TimelineAtlasHandle {
  jumpToPeriod: (periodId: TimelinePeriodId) => void;
  jumpToNow: () => void;
  focusNode: (nodeId: string) => void;
}

interface TimelineAtlasProps {
  layout: TimelineLayout;
  itemsById: Map<string, ResolvedTimelineItem>;
  zoom: number;
  onZoomChange: (nextZoom: number) => void;
  viewportRef: React.RefObject<HTMLDivElement | null>;
  worldRef: React.RefObject<HTMLDivElement | null>;
  viewStateRef?: React.RefObject<TimelineViewState | null>;
  dropTarget: TimelineDropTarget | null;
  draggingItem: ResolvedTimelineItem | null;
  draggingNodeId: string | null;
  onActivePeriodChange: (periodId: TimelinePeriodId) => void;
  onStartNodeDrag: (e: React.PointerEvent, item: ResolvedTimelineItem) => void;
  onRemoveNode: (id: string) => void;
}

interface TimelineNodeCardProps {
  positioned: TimelineLayout["nodes"][number];
  item: ResolvedTimelineItem;
  isBeingDragged: boolean;
  isBranchTargetParent: boolean;
  isFocused: boolean;
  onHoverEnter: (id: string) => void;
  onHoverLeave: (id: string) => void;
  onStartNodeDrag: (e: React.PointerEvent, item: ResolvedTimelineItem) => void;
  onRemoveNode: (id: string) => void;
}

const TimelineNodeCard = React.memo(function TimelineNodeCard({
  positioned,
  item,
  isBeingDragged,
  isBranchTargetParent,
  isFocused,
  onHoverEnter,
  onHoverLeave,
  onStartNodeDrag,
  onRemoveNode,
}: TimelineNodeCardProps) {
  const { node, x, y, isBranch } = positioned;
  const progressRatio =
    item.progress && item.progress.total > 0
      ? Math.min(1, item.progress.completed / item.progress.total)
      : null;

  return (
    <article
      data-atlas-node="true"
      data-flip-id={node.id}
      data-flip-skip={isBeingDragged ? "true" : undefined}
      data-testid={`timeline-node-${node.id}`}
      className={[
        "mw-atlas-node",
        `is-tone-${item.tone}`,
        isBranch ? "is-branch" : "is-main",
        item.done ? "is-done" : "",
        isBeingDragged ? "is-dragging" : "",
        isBranchTargetParent ? "is-branch-parent-target" : "",
        isFocused ? "is-focused" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      style={{
        left: `${x}px`,
        top: `${y}px`,
        width: `${NODE_WIDTH}px`,
        height: `${NODE_HEIGHT}px`,
      }}
      onMouseEnter={() => onHoverEnter(node.id)}
      onMouseLeave={() => onHoverLeave(node.id)}
      onFocus={() => onHoverEnter(node.id)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          onHoverLeave(node.id);
        }
      }}
      onPointerDown={(e) => onStartNodeDrag(e, item)}
      onDoubleClick={() => item.onOpen?.()}
    >
      <div className="mw-atlas-node-body">
        <div className="mw-atlas-node-meta">
          <span className="mw-atlas-node-time">
            {isBranch ? "支线" : formatMinute(node.minuteOfDay)}
          </span>
          <div className="mw-atlas-node-actions">
            {item.onOpen && (
              <button
                type="button"
                data-no-drag="true"
                className="mw-atlas-node-btn"
                aria-label={`进入「${item.title}」`}
                title={
                  item.ref.kind === "english" || item.ref.kind === "english-skill"
                    ? "进入英语练习"
                    : "进入练习"
                }
                onClick={(e) => {
                  e.stopPropagation();
                  item.onOpen?.();
                }}
              >
                <ArrowUpRight size={13} aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              data-no-drag="true"
              className="mw-atlas-node-btn is-remove"
              aria-label={`从时间轴移出「${item.title}」`}
              title="从时间轴移出"
              onClick={(e) => {
                e.stopPropagation();
                onRemoveNode(node.id);
              }}
            >
              <X size={13} aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="mw-atlas-node-detail">
          {item.badge && <span className="mw-atlas-node-badge">{item.badge}</span>}
          {progressRatio !== null && (
            <span className="mw-atlas-node-meter" aria-hidden="true">
              <span style={{ width: `${Math.round(progressRatio * 100)}%` }} />
            </span>
          )}
        </div>
      </div>

      <div className="mw-atlas-node-ribbon">
        {item.onToggleDone ? (
          <button
            type="button"
            data-no-drag="true"
            className={`mw-atlas-diamond-btn${item.done ? " is-checked" : ""}`}
            aria-label={`时间轴切换「${item.title}」完成状态`}
            aria-pressed={item.done}
            onClick={(e) => {
              e.stopPropagation();
              item.onToggleDone?.();
            }}
          >
            {item.done ? (
              <Check size={10} strokeWidth={3} aria-hidden="true" />
            ) : (
              <span className="mw-atlas-diamond" aria-hidden="true" />
            )}
          </button>
        ) : (
          <span className="mw-atlas-diamond-slot" aria-hidden="true">
            <span className="mw-atlas-diamond" />
          </span>
        )}
        <span className="mw-atlas-node-title" title={item.title}>
          {item.title}
        </span>
      </div>
    </article>
  );
});

const HOURS = Array.from({ length: 19 }, (_, idx) => 6 + idx); // 06:00 .. 24:00

const HOUR_TICK_ELEMENTS = HOURS.map((hour) => {
  const minute = hour * 60;
  const x = minuteToX(minute);
  const isBoundary = hour === 6 || hour === 12 || hour === 18 || hour === 24;
  return (
    <g key={hour} className={isBoundary ? "mw-atlas-tick is-major" : "mw-atlas-tick"}>
      <line x1={x} y1={24} x2={x} y2={MAIN_TRACK_Y + 6} />
      <circle cx={x} cy={MAIN_TRACK_Y} r={isBoundary ? 2.5 : 1.5} />
      <text x={x} y={16} textAnchor="middle">
        {formatMinute(minute)}
      </text>
    </g>
  );
});

export function currentMinuteOfDay(): number {
  const now = new Date();
  return now.getHours() * 60 + now.getMinutes();
}

const TimeMarker = React.memo(function TimeMarker({ height }: { height: number }) {
  const [minute, setMinute] = useState(currentMinuteOfDay);
  useEffect(() => watchVisibleMinute(() => setMinute(currentMinuteOfDay())), []);
  if (minute < TIMELINE_START_MINUTE || minute > TIMELINE_END_MINUTE) return null;
  const x = minuteToX(minute);
  return (
    <g className="mw-atlas-now">
      <line x1={x} y1={26} x2={x} y2={height - 16} />
      <polygon
        points={`${x},${MAIN_TRACK_Y - 4.5} ${x + 4.5},${MAIN_TRACK_Y} ${x},${MAIN_TRACK_Y + 4.5} ${x - 4.5},${MAIN_TRACK_Y}`}
      />
    </g>
  );
});

function clampZoom(value: number): number {
  return Math.round(Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, value)) * 100) / 100;
}

function scrollViewport(vp: HTMLDivElement, options: ScrollToOptions) {
  if (typeof vp.scrollTo === "function") {
    vp.scrollTo(options);
  } else {
    if (typeof options.left === "number") vp.scrollLeft = options.left;
    if (typeof options.top === "number") vp.scrollTop = options.top;
  }
}

export const TimelineAtlas = React.memo(
  React.forwardRef<TimelineAtlasHandle, TimelineAtlasProps>(function TimelineAtlas(
    {
      layout,
      itemsById,
      zoom,
      onZoomChange,
      viewportRef,
      worldRef,
      viewStateRef,
      dropTarget,
      draggingItem,
      draggingNodeId,
      onActivePeriodChange,
      onStartNodeDrag,
      onRemoveNode,
    },
    ref,
  ) {
    const [hoveredId, setHoveredId] = useState<string | null>(null);
    const [focusedNodeId, setFocusedNodeId] = useState<string | null>(null);
    const [isPanning, setIsPanning] = useState(false);
    const focusTimerRef = useRef<number | null>(null);
    const panStateRef = useRef<{
      pointerId: number;
      startX: number;
      startY: number;
      scrollLeft: number;
      scrollTop: number;
      lastX: number;
      lastY: number;
      lastTime: number;
      vx: number;
      vy: number;
    } | null>(null);
    const inertiaRafRef = useRef(0);
    const scrollSyncRafRef = useRef(0);
    const lastPeriodRef = useRef<TimelinePeriodId | null>(null);
    const zoomRef = useRef(zoom);
    zoomRef.current = zoom;
    const pendingZoomAnchorRef = useRef<{
      worldX: number;
      worldY: number;
      offsetX: number;
      offsetY: number;
    } | null>(null);
    const initialCenteredRef = useRef(false);

    const layoutFlipKey = useMemo(
      () => layout.nodes.map((n) => `${n.node.id}:${Math.round(n.x)}:${Math.round(n.y)}`).join("|"),
      [layout.nodes],
    );
    useFlipGroup(worldRef, layoutFlipKey, {
      duration: 260,
      enterDuration: 300,
      scale: zoom,
    });

    const stopInertia = useCallback(() => {
      if (inertiaRafRef.current) {
        window.cancelAnimationFrame(inertiaRafRef.current);
        inertiaRafRef.current = 0;
      }
    }, []);

    const notifyPeriod = useCallback(
      (periodId: TimelinePeriodId) => {
        if (lastPeriodRef.current === periodId) return;
        lastPeriodRef.current = periodId;
        onActivePeriodChange(periodId);
      },
      [onActivePeriodChange],
    );

    const persistViewState = useCallback(
      (vp: HTMLDivElement, currentZoom = zoomRef.current) => {
        if (viewStateRef) {
          viewStateRef.current = {
            scrollLeft: vp.scrollLeft,
            scrollTop: vp.scrollTop,
            zoom: currentZoom,
          };
        }
      },
      [viewStateRef],
    );

    useEffect(() => {
      return () => {
        stopInertia();
        if (scrollSyncRafRef.current) {
          window.cancelAnimationFrame(scrollSyncRafRef.current);
          scrollSyncRafRef.current = 0;
        }
        if (focusTimerRef.current !== null) {
          window.clearTimeout(focusTimerRef.current);
        }
      };
    }, [stopInertia]);

    const applyAnchoredZoom = useCallback(
      (nextZoom: number, offsetX?: number, offsetY?: number) => {
        const clamped = clampZoom(nextZoom);
        const curZoom = zoomRef.current;
        if (clamped === curZoom) return;
        const vp = viewportRef.current;
        if (vp) {
          const ox = offsetX ?? vp.clientWidth * 0.5;
          const oy = offsetY ?? vp.clientHeight * 0.5;
          pendingZoomAnchorRef.current = {
            worldX: (vp.scrollLeft + ox) / curZoom,
            worldY: (vp.scrollTop + oy) / curZoom,
            offsetX: ox,
            offsetY: oy,
          };
        }
        onZoomChange(clamped);
      },
      [onZoomChange, viewportRef],
    );

    useLayoutEffect(() => {
      const anchor = pendingZoomAnchorRef.current;
      const vp = viewportRef.current;
      if (!anchor || !vp) return;
      pendingZoomAnchorRef.current = null;
      vp.scrollLeft = Math.max(0, anchor.worldX * zoom - anchor.offsetX);
      vp.scrollTop = Math.max(0, anchor.worldY * zoom - anchor.offsetY);
      persistViewState(vp, zoom);
    }, [persistViewState, viewportRef, zoom]);

    const scrollToMinute = useCallback(
      (minute: number, smooth = true) => {
        const vp = viewportRef.current;
        if (!vp) return;
        stopInertia();
        const targetWorldX = minuteToX(minute);
        const rawLeft = Math.max(0, targetWorldX * zoomRef.current - vp.clientWidth * 0.32);
        const targetLeft = rawLeft < (TIMELINE_PADDING_LEFT + 28) * zoomRef.current ? 0 : rawLeft;
        const useSmooth = smooth && !prefersReducedMotion();
        scrollViewport(vp, { left: targetLeft, behavior: useSmooth ? "smooth" : "auto" });
      },
      [stopInertia, viewportRef],
    );

    useImperativeHandle(
      ref,
      () => ({
        jumpToPeriod(periodId: TimelinePeriodId) {
          const period = TIMELINE_PERIODS.find((p) => p.id === periodId);
          if (!period) return;
          notifyPeriod(periodId);
          scrollToMinute(period.startMinute + 60, true);
        },
        jumpToNow() {
          const current = currentMinuteOfDay();
          const clamped = Math.max(
            TIMELINE_START_MINUTE,
            Math.min(TIMELINE_END_MINUTE - 60, current),
          );
          notifyPeriod(periodForMinute(clamped));
          scrollToMinute(clamped, true);
        },
        focusNode(nodeId: string) {
          const pos = layout.nodeById.get(nodeId);
          const vp = viewportRef.current;
          if (!pos || !vp) return;
          stopInertia();
          const curZoom = zoomRef.current;
          const targetLeft = Math.max(0, (pos.x + NODE_WIDTH / 2) * curZoom - vp.clientWidth / 2);
          const targetTop = Math.max(0, (pos.y + NODE_HEIGHT / 2) * curZoom - vp.clientHeight / 2);
          scrollViewport(vp, {
            left: targetLeft,
            top: targetTop,
            behavior: prefersReducedMotion() ? "auto" : "smooth",
          });
          notifyPeriod(periodForMinute(pos.node.minuteOfDay));
          setFocusedNodeId(nodeId);
          if (focusTimerRef.current !== null) window.clearTimeout(focusTimerRef.current);
          focusTimerRef.current = window.setTimeout(() => {
            focusTimerRef.current = null;
            setFocusedNodeId((cur) => (cur === nodeId ? null : cur));
          }, 950);
        },
      }),
      [layout.nodeById, notifyPeriod, scrollToMinute, stopInertia, viewportRef],
    );

    // Restore persisted scroll position or center near first scheduled node / current hour on initial mount
    useEffect(() => {
      if (initialCenteredRef.current) return;
      const vp = viewportRef.current;
      if (!vp) return;
      initialCenteredRef.current = true;
      const saved = viewStateRef?.current;
      if (saved) {
        scrollViewport(vp, { left: saved.scrollLeft, top: saved.scrollTop, behavior: "auto" });
        const centerWorldX = (saved.scrollLeft + vp.clientWidth * 0.42) / saved.zoom;
        notifyPeriod(periodForMinute(xToMinute(centerWorldX)));
        return;
      }
      const firstMain = layout.nodes.find((n) => !n.isBranch);
      const minute = firstMain
        ? firstMain.node.minuteOfDay
        : Math.max(8 * 60, Math.min(21 * 60, currentMinuteOfDay()));
      scrollToMinute(minute, false);
      notifyPeriod(periodForMinute(minute));
    }, [layout.nodes, notifyPeriod, scrollToMinute, viewStateRef, viewportRef]);

    const syncActivePeriod = useCallback(() => {
      if (scrollSyncRafRef.current) return;
      scrollSyncRafRef.current = window.requestAnimationFrame(() => {
        scrollSyncRafRef.current = 0;
        const vp = viewportRef.current;
        if (!vp) return;
        const curZoom = zoomRef.current;
        persistViewState(vp, curZoom);
        const centerWorldX = (vp.scrollLeft + vp.clientWidth * 0.42) / curZoom;
        notifyPeriod(periodForMinute(xToMinute(centerWorldX)));
      });
    }, [notifyPeriod, persistViewState, viewportRef]);

    // Non-passive native wheel listener so Ctrl/Cmd+wheel and trackpad pinch zoom smoothly without zooming the page
    useEffect(() => {
      const vp = viewportRef.current;
      if (!vp) return;
      const onWheel = (e: WheelEvent) => {
        stopInertia();
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
          const rect = vp.getBoundingClientRect();
          const delta =
            Math.abs(e.deltaY) < 40
              ? Math.max(-0.12, Math.min(0.12, -e.deltaY * 0.006))
              : e.deltaY < 0
                ? 0.08
                : -0.08;
          applyAnchoredZoom(zoomRef.current + delta, e.clientX - rect.left, e.clientY - rect.top);
          return;
        }
        const canScrollVertically = vp.scrollHeight > vp.clientHeight + 4;
        if (!canScrollVertically && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
          e.preventDefault();
          vp.scrollLeft += e.deltaY;
        }
      };
      vp.addEventListener("wheel", onWheel, { passive: false });
      return () => vp.removeEventListener("wheel", onWheel);
    }, [applyAnchoredZoom, stopInertia, viewportRef]);

    const handleBackgroundPointerDown = useCallback(
      (e: React.PointerEvent<HTMLDivElement>) => {
        if (e.button !== 0) return;
        const target = e.target as HTMLElement | null;
        if (target?.closest("[data-atlas-node='true'], button, input")) return;
        const vp = viewportRef.current;
        if (!vp) return;
        stopInertia();
        const now = performance.now();
        panStateRef.current = {
          pointerId: e.pointerId,
          startX: e.clientX,
          startY: e.clientY,
          scrollLeft: vp.scrollLeft,
          scrollTop: vp.scrollTop,
          lastX: e.clientX,
          lastY: e.clientY,
          lastTime: now,
          vx: 0,
          vy: 0,
        };
        setIsPanning(true);
        try {
          vp.setPointerCapture?.(e.pointerId);
        } catch {
          // Synthetic or already-ended pointers can reject capture with DOMException.
        }
      },
      [stopInertia, viewportRef],
    );

    const handleBackgroundPointerMove = useCallback(
      (e: React.PointerEvent<HTMLDivElement>) => {
        const pan = panStateRef.current;
        const vp = viewportRef.current;
        if (!pan || !vp || pan.pointerId !== e.pointerId) return;
        const now = performance.now();
        const dt = Math.max(4, Math.min(64, now - pan.lastTime));
        const instVx = (pan.lastX - e.clientX) / dt;
        const instVy = (pan.lastY - e.clientY) / dt;
        const alpha = 1 - Math.exp(-dt / 22);
        pan.vx += (instVx - pan.vx) * alpha;
        pan.vy += (instVy - pan.vy) * alpha;
        pan.lastX = e.clientX;
        pan.lastY = e.clientY;
        pan.lastTime = now;
        vp.scrollLeft = pan.scrollLeft - (e.clientX - pan.startX);
        vp.scrollTop = pan.scrollTop - (e.clientY - pan.startY);
      },
      [viewportRef],
    );

    const endPan = useCallback(
      (e: React.PointerEvent<HTMLDivElement>) => {
        const pan = panStateRef.current;
        if (!pan || pan.pointerId !== e.pointerId) return;
        panStateRef.current = null;
        setIsPanning(false);
        const vp = viewportRef.current;
        try {
          vp?.releasePointerCapture?.(e.pointerId);
        } catch {
          // Capture may already have been released by the browser.
        }

        // Smooth inertial coast when releasing a fast pan gesture
        const staleMs = performance.now() - pan.lastTime;
        if (
          !vp ||
          e.type === "pointercancel" ||
          staleMs > 80 ||
          prefersReducedMotion() ||
          Math.hypot(pan.vx, pan.vy) < 0.14
        ) {
          return;
        }
        let vx = Math.max(-2.6, Math.min(2.6, pan.vx));
        let vy = Math.max(-2.0, Math.min(2.0, pan.vy));
        let prevTime = performance.now();
        const stepInertia = (now: number) => {
          const dtMs = Math.max(1, Math.min(34, now - prevTime));
          prevTime = now;
          const prevLeft = vp.scrollLeft;
          const prevTop = vp.scrollTop;
          vp.scrollLeft += vx * dtMs;
          vp.scrollTop += vy * dtMs;
          if (Math.abs(vp.scrollLeft - prevLeft) < 0.1) vx = 0;
          if (Math.abs(vp.scrollTop - prevTop) < 0.1) vy = 0;
          const decay = Math.exp(-0.0062 * dtMs);
          vx *= decay;
          vy *= decay;
          if (Math.hypot(vx, vy) < 0.025) {
            inertiaRafRef.current = 0;
            return;
          }
          inertiaRafRef.current = window.requestAnimationFrame(stepInertia);
        };
        inertiaRafRef.current = window.requestAnimationFrame(stepInertia);
      },
      [viewportRef],
    );

    const handleHoverEnter = useCallback((id: string) => setHoveredId(id), []);
    const handleHoverLeave = useCallback(
      (id: string) => setHoveredId((prev) => (prev === id ? null : prev)),
      [],
    );

    const highlightedParentId = useMemo(() => {
      if (dropTarget?.mode === "branch") return dropTarget.parentId;
      if (!hoveredId) return null;
      const hovered = layout.nodeById.get(hoveredId);
      if (!hovered) return null;
      return hovered.isBranch ? hovered.node.parentId : hovered.node.id;
    }, [dropTarget, hoveredId, layout.nodeById]);

    return (
      <section
        className={`mw-atlas${draggingItem ? " is-receiving-drag" : ""}`}
        aria-label="今日时间轴"
        data-testid="home-timeline-atlas"
      >
        {/* Subtle Concentric Astrolabe Ring Framing the Entire Unified Horizon */}
        <svg
          className="mw-atlas-astrolabe"
          viewBox="0 0 1200 640"
          preserveAspectRatio="xMidYMid slice"
          aria-hidden="true"
        >
          <circle className="mw-atlas-ring-outer" cx="600" cy="320" r="540" />
          <circle className="mw-atlas-ring-inner" cx="600" cy="320" r="522" />
          <circle className="mw-atlas-ring-tick" cx="600" cy="320" r="368" />
        </svg>

        <div
          ref={viewportRef}
          className={`mw-atlas-viewport${isPanning ? " is-panning" : ""}`}
          onScroll={syncActivePeriod}
          onPointerDown={handleBackgroundPointerDown}
          onPointerMove={handleBackgroundPointerMove}
          onPointerUp={endPan}
          onPointerCancel={endPan}
          data-testid="timeline-viewport"
        >
          <div
            className="mw-atlas-spacer"
            style={{
              width: `${Math.round(layout.width * zoom)}px`,
              height: `${Math.round(layout.height * zoom)}px`,
            }}
          >
            <div
              ref={worldRef}
              className="mw-atlas-world"
              style={{
                width: `${layout.width}px`,
                height: `${layout.height}px`,
                transform: `scale(${zoom})`,
              }}
            >
              {/* SVG Tracks, Hour Ruler & Orthogonal Connectors */}
              <svg
                className="mw-atlas-svg"
                width={layout.width}
                height={layout.height}
                viewBox={`0 0 ${layout.width} ${layout.height}`}
                aria-hidden="true"
              >
                <line
                  className="mw-atlas-rail-base"
                  x1={24}
                  y1={MAIN_TRACK_Y}
                  x2={layout.width - 24}
                  y2={MAIN_TRACK_Y}
                />

                {HOUR_TICK_ELEMENTS}

                <TimeMarker height={layout.height} />

                {layout.connectors.map((conn) => {
                  const active =
                    highlightedParentId !== null &&
                    (conn.parentId === highlightedParentId || conn.nodeId === hoveredId);
                  return (
                    <path
                      key={conn.id}
                      d={conn.path}
                      className={`mw-atlas-connector is-${conn.kind}${active ? " is-active" : ""}`}
                    />
                  );
                })}

                {layout.nodes.map((main) => {
                  if (!main.branchCount) return null;
                  const trunkX = main.x + BRANCH_TRUNK_OFFSET_X;
                  return (
                    <circle
                      key={`junc:${main.node.id}`}
                      className={`mw-atlas-junction${highlightedParentId === main.node.id ? " is-active" : ""}`}
                      cx={trunkX}
                      cy={MAIN_TRACK_Y}
                      r={3}
                    />
                  );
                })}

                {dropTarget && (
                  <g className="mw-atlas-drop-svg">
                    {dropTarget.mode === "branch" ? (
                      <>
                        <path
                          d={buildBranchPath(
                            dropTarget.trunkX,
                            MAIN_TRACK_Y,
                            dropTarget.x,
                            dropTarget.trackY,
                          )}
                          className="mw-atlas-drop-path"
                        />
                        <circle
                          cx={dropTarget.trunkX}
                          cy={MAIN_TRACK_Y}
                          r={3.5}
                          className="mw-atlas-drop-dot"
                        />
                      </>
                    ) : (
                      <>
                        <line
                          x1={dropTarget.x}
                          y1={24}
                          x2={dropTarget.x}
                          y2={MAIN_TRACK_Y + 18}
                          className="mw-atlas-drop-guide"
                        />
                        <polygon
                          points={`${dropTarget.x},${MAIN_TRACK_Y - 5} ${dropTarget.x + 5},${MAIN_TRACK_Y} ${dropTarget.x},${MAIN_TRACK_Y + 5} ${dropTarget.x - 5},${MAIN_TRACK_Y}`}
                          className="mw-atlas-drop-dot"
                        />
                      </>
                    )}
                  </g>
                )}
              </svg>

              {/* Empty state visual slot silhouettes */}
              {layout.nodes.length === 0 && !dropTarget && (
                <div className="mw-atlas-empty-slots" aria-hidden="true">
                  {EMPTY_GHOST_MINUTES.map((minute) => {
                    const x = minuteToX(minute);
                    const y = MAIN_TRACK_Y - (NODE_HEIGHT - 13);
                    return (
                      <div
                        key={minute}
                        className="mw-atlas-ghost-slot"
                        style={{
                          left: `${x}px`,
                          top: `${y}px`,
                          width: `${NODE_WIDTH}px`,
                          height: `${NODE_HEIGHT}px`,
                        }}
                      >
                        <span className="mw-atlas-ghost-time">{formatMinute(minute)}</span>
                        <span className="mw-atlas-ghost-bar">
                          <span className="mw-atlas-diamond is-hollow" />
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Live Drop Target Ghost Card */}
              {dropTarget && draggingItem && (
                <div
                  className={`mw-atlas-drop-preview is-tone-${draggingItem.tone}`}
                  style={{
                    left: `${dropTarget.x}px`,
                    top: `${dropTarget.y}px`,
                    width: `${NODE_WIDTH}px`,
                    height: `${NODE_HEIGHT}px`,
                  }}
                  aria-hidden="true"
                >
                  <div className="mw-atlas-node-body">
                    <span className="mw-atlas-node-time">
                      {dropTarget.mode === "main" ? formatMinute(dropTarget.minuteOfDay) : "支线"}
                    </span>
                  </div>
                  <div className="mw-atlas-node-ribbon">
                    <span className="mw-atlas-diamond" />
                    <span className="mw-atlas-node-title">{draggingItem.title}</span>
                  </div>
                </div>
              )}

              {/* Placed Event Nodes */}
              {layout.nodes.map((positioned) => {
                const item = itemsById.get(positioned.node.id);
                if (!item) return null;
                return (
                  <TimelineNodeCard
                    key={positioned.node.id}
                    positioned={positioned}
                    item={item}
                    isBeingDragged={draggingNodeId === positioned.node.id}
                    isBranchTargetParent={
                      dropTarget?.mode === "branch" && dropTarget.parentId === positioned.node.id
                    }
                    isFocused={focusedNodeId === positioned.node.id}
                    onHoverEnter={handleHoverEnter}
                    onHoverLeave={handleHoverLeave}
                    onStartNodeDrag={onStartNodeDrag}
                    onRemoveNode={onRemoveNode}
                  />
                );
              })}
            </div>
          </div>
        </div>

        {/* Minimal Floating Zoom Slider */}
        <div className="mw-atlas-zoom" role="group" aria-label="时间轴缩放">
          <button
            type="button"
            className="mw-atlas-zoom-btn"
            aria-label="缩小时间轴"
            aria-disabled={zoom <= MIN_ZOOM || undefined}
            onClick={() => {
              if (zoom > MIN_ZOOM) applyAnchoredZoom(zoom - 0.15);
            }}
          >
            <Minus size={12} aria-hidden="true" />
          </button>
          <input
            type="range"
            className="mw-atlas-zoom-range"
            aria-label="缩放比例"
            aria-valuetext={`${Math.round(zoom * 100)}%`}
            min={MIN_ZOOM}
            max={MAX_ZOOM}
            step={0.05}
            value={zoom}
            onChange={(e) => applyAnchoredZoom(Number(e.target.value))}
          />
          <button
            type="button"
            className="mw-atlas-zoom-btn"
            aria-label="放大时间轴"
            aria-disabled={zoom >= MAX_ZOOM || undefined}
            onClick={() => {
              if (zoom < MAX_ZOOM) applyAnchoredZoom(zoom + 0.15);
            }}
          >
            <Plus size={12} aria-hidden="true" />
          </button>
        </div>
      </section>
    );
  }),
);
