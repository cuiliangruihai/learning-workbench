import React, {
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { ArrowUpRight, Check, Minus, Plus, X } from "lucide-react";
import { useFlipGroup } from "@/design-system";
import {
  BRANCH_TRUNK_OFFSET_X,
  EMPTY_GHOST_MINUTES,
  MAIN_TRACK_Y,
  MAX_ZOOM,
  MIN_ZOOM,
  NODE_HEIGHT,
  NODE_WIDTH,
  TIMELINE_END_MINUTE,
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
  dropTarget: TimelineDropTarget | null;
  draggingItem: ResolvedTimelineItem | null;
  draggingNodeId: string | null;
  onActivePeriodChange: (periodId: TimelinePeriodId) => void;
  onStartNodeDrag: (e: React.PointerEvent, item: ResolvedTimelineItem) => void;
  onRemoveNode: (id: string) => void;
}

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
    const [nowMinute, setNowMinute] = useState<number>(() => currentMinuteOfDay());
    const [isPanning, setIsPanning] = useState(false);
    const focusTimerRef = useRef<number | null>(null);
    const panStateRef = useRef<{
      pointerId: number;
      startX: number;
      startY: number;
      scrollLeft: number;
      scrollTop: number;
    } | null>(null);
    const initialCenteredRef = useRef(false);

    const layoutFlipKey = useMemo(
      () => layout.nodes.map((n) => `${n.node.id}:${Math.round(n.x)}:${Math.round(n.y)}`).join("|"),
      [layout.nodes],
    );
    useFlipGroup(worldRef, layoutFlipKey, {
      duration: 400,
      enterDuration: 460,
      scale: zoom,
    });

    useEffect(() => {
      return () => {
        if (focusTimerRef.current !== null) {
          window.clearTimeout(focusTimerRef.current);
        }
      };
    }, []);

    useEffect(() => {
      const timer = window.setInterval(() => {
        setNowMinute(currentMinuteOfDay());
      }, 60_000);
      return () => window.clearInterval(timer);
    }, []);

    const scrollToMinute = useCallback(
      (minute: number, smooth = true) => {
        const vp = viewportRef.current;
        if (!vp) return;
        const targetWorldX = minuteToX(minute);
        const targetLeft = Math.max(0, targetWorldX * zoom - vp.clientWidth * 0.32);
        scrollViewport(vp, { left: targetLeft, behavior: smooth ? "smooth" : "auto" });
      },
      [viewportRef, zoom],
    );

    useImperativeHandle(
      ref,
      () => ({
        jumpToPeriod(periodId: TimelinePeriodId) {
          const period = TIMELINE_PERIODS.find((p) => p.id === periodId);
          if (!period) return;
          onActivePeriodChange(periodId);
          scrollToMinute(period.startMinute + 60, true);
        },
        jumpToNow() {
          const current = currentMinuteOfDay();
          const clamped = Math.max(
            TIMELINE_START_MINUTE,
            Math.min(TIMELINE_END_MINUTE - 60, current),
          );
          onActivePeriodChange(periodForMinute(clamped));
          scrollToMinute(clamped, true);
        },
        focusNode(nodeId: string) {
          const pos = layout.nodeById.get(nodeId);
          const vp = viewportRef.current;
          if (!pos || !vp) return;
          const targetLeft = Math.max(0, (pos.x + NODE_WIDTH / 2) * zoom - vp.clientWidth / 2);
          const targetTop = Math.max(0, (pos.y + NODE_HEIGHT / 2) * zoom - vp.clientHeight / 2);
          scrollViewport(vp, { left: targetLeft, top: targetTop, behavior: "smooth" });
          onActivePeriodChange(periodForMinute(pos.node.minuteOfDay));
          setFocusedNodeId(nodeId);
          if (focusTimerRef.current !== null) window.clearTimeout(focusTimerRef.current);
          focusTimerRef.current = window.setTimeout(() => {
            focusTimerRef.current = null;
            setFocusedNodeId((cur) => (cur === nodeId ? null : cur));
          }, 950);
        },
      }),
      [layout.nodeById, onActivePeriodChange, scrollToMinute, viewportRef, zoom],
    );

    // Center near first scheduled node or current hour on initial mount
    useEffect(() => {
      if (initialCenteredRef.current) return;
      const vp = viewportRef.current;
      if (!vp) return;
      initialCenteredRef.current = true;
      const firstMain = layout.nodes.find((n) => !n.isBranch);
      const minute = firstMain
        ? firstMain.node.minuteOfDay
        : Math.max(8 * 60, Math.min(21 * 60, currentMinuteOfDay()));
      scrollToMinute(minute, false);
      onActivePeriodChange(periodForMinute(minute));
    }, [layout.nodes, onActivePeriodChange, scrollToMinute, viewportRef]);

    const syncActivePeriod = useCallback(() => {
      const vp = viewportRef.current;
      if (!vp) return;
      const centerWorldX = (vp.scrollLeft + vp.clientWidth * 0.42) / zoom;
      onActivePeriodChange(periodForMinute(xToMinute(centerWorldX)));
    }, [onActivePeriodChange, viewportRef, zoom]);

    const handleViewportWheel = useCallback(
      (e: React.WheelEvent<HTMLDivElement>) => {
        const vp = viewportRef.current;
        if (!vp) return;
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
          const factor = e.deltaY < 0 ? 0.08 : -0.08;
          onZoomChange(clampZoom(zoom + factor));
          return;
        }
        const canScrollVertically = vp.scrollHeight > vp.clientHeight + 4;
        if (!canScrollVertically && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
          vp.scrollLeft += e.deltaY;
        }
      },
      [onZoomChange, viewportRef, zoom],
    );

    const handleBackgroundPointerDown = useCallback(
      (e: React.PointerEvent<HTMLDivElement>) => {
        if (e.button !== 0) return;
        const target = e.target as HTMLElement | null;
        if (target?.closest("[data-atlas-node='true'], button, input")) return;
        const vp = viewportRef.current;
        if (!vp) return;
        panStateRef.current = {
          pointerId: e.pointerId,
          startX: e.clientX,
          startY: e.clientY,
          scrollLeft: vp.scrollLeft,
          scrollTop: vp.scrollTop,
        };
        setIsPanning(true);
        vp.setPointerCapture?.(e.pointerId);
      },
      [viewportRef],
    );

    const handleBackgroundPointerMove = useCallback(
      (e: React.PointerEvent<HTMLDivElement>) => {
        const pan = panStateRef.current;
        const vp = viewportRef.current;
        if (!pan || !vp || pan.pointerId !== e.pointerId) return;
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
        viewportRef.current?.releasePointerCapture?.(e.pointerId);
      },
      [viewportRef],
    );

    const nowVisible = nowMinute >= TIMELINE_START_MINUTE && nowMinute <= TIMELINE_END_MINUTE;
    const nowX = minuteToX(nowMinute);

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
          onWheel={handleViewportWheel}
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

                {nowVisible && (
                  <g className="mw-atlas-now">
                    <line x1={nowX} y1={26} x2={nowX} y2={layout.height - 16} />
                    <polygon
                      points={`${nowX},${MAIN_TRACK_Y - 4.5} ${nowX + 4.5},${MAIN_TRACK_Y} ${nowX},${MAIN_TRACK_Y + 4.5} ${nowX - 4.5},${MAIN_TRACK_Y}`}
                    />
                  </g>
                )}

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

                {layout.nodes
                  .filter((n) => !n.isBranch)
                  .map((main) => {
                    const hasBranch = layout.connectors.some((c) => c.parentId === main.node.id);
                    if (!hasBranch) return null;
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
                const { node, x, y, isBranch } = positioned;
                const item = itemsById.get(node.id);
                if (!item) return null;
                const isBeingDragged = draggingNodeId === node.id;
                const isBranchTargetParent =
                  dropTarget?.mode === "branch" && dropTarget.parentId === node.id;
                const progressRatio =
                  item.progress && item.progress.total > 0
                    ? Math.min(1, item.progress.completed / item.progress.total)
                    : null;

                return (
                  <article
                    key={node.id}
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
                      focusedNodeId === node.id ? "is-focused" : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    style={{
                      left: `${x}px`,
                      top: `${y}px`,
                      width: `${NODE_WIDTH}px`,
                      height: `${NODE_HEIGHT}px`,
                    }}
                    onMouseEnter={() => setHoveredId(node.id)}
                    onMouseLeave={() => setHoveredId((prev) => (prev === node.id ? null : prev))}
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
                              title="进入练习"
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
                            title="移回待办"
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
            disabled={zoom <= MIN_ZOOM}
            onClick={() => onZoomChange(clampZoom(zoom - 0.15))}
          >
            <Minus size={12} aria-hidden="true" />
          </button>
          <input
            type="range"
            className="mw-atlas-zoom-range"
            aria-label="缩放比例"
            min={MIN_ZOOM}
            max={MAX_ZOOM}
            step={0.05}
            value={zoom}
            onChange={(e) => onZoomChange(clampZoom(Number(e.target.value)))}
          />
          <button
            type="button"
            className="mw-atlas-zoom-btn"
            aria-label="放大时间轴"
            disabled={zoom >= MAX_ZOOM}
            onClick={() => onZoomChange(clampZoom(zoom + 0.15))}
          >
            <Plus size={12} aria-hidden="true" />
          </button>
        </div>
      </section>
    );
  }),
);
