export type TimelinePeriodId = "morning" | "afternoon" | "evening";

export interface TimelinePeriod {
  id: TimelinePeriodId;
  label: string;
  startMinute: number;
  endMinute: number;
}

export type TimelineItemRef =
  | { kind: "manual"; todoId: string }
  | { kind: "subject"; scopeId: string; subject: string }
  | { kind: "english" }
  | { kind: "english-skill"; skillKey: string };

export interface TimelineNode {
  id: string;
  ref: TimelineItemRef;
  parentId: string | null;
  minuteOfDay: number;
  branchOrder: number;
}

export interface PositionedTimelineNode {
  node: TimelineNode;
  x: number;
  y: number;
  trackY: number;
  anchorX: number;
  isBranch: boolean;
  branchDepth: number;
}

export interface TimelineConnector {
  id: string;
  kind: "main" | "branch";
  path: string;
  parentId?: string;
  nodeId: string;
}

export interface TimelineLayout {
  width: number;
  height: number;
  mainTrackY: number;
  nodes: PositionedTimelineNode[];
  nodeById: Map<string, PositionedTimelineNode>;
  connectors: TimelineConnector[];
  maxBranches: number;
}

export type TimelineDropTarget =
  | {
      mode: "main";
      minuteOfDay: number;
      x: number;
      y: number;
      trackY: number;
    }
  | {
      mode: "branch";
      parentId: string;
      branchOrder: number;
      trunkX: number;
      x: number;
      y: number;
      trackY: number;
    };

export const TIMELINE_START_MINUTE = 6 * 60; // 06:00
export const TIMELINE_END_MINUTE = 24 * 60; // 24:00
export const TIMELINE_TOTAL_MINUTES = TIMELINE_END_MINUTE - TIMELINE_START_MINUTE;

export const TIMELINE_PERIODS: readonly TimelinePeriod[] = [
  { id: "morning", label: "晨间", startMinute: 6 * 60, endMinute: 12 * 60 },
  { id: "afternoon", label: "午后", startMinute: 12 * 60, endMinute: 18 * 60 },
  { id: "evening", label: "夜间", startMinute: 18 * 60, endMinute: 24 * 60 },
];

export const TIMELINE_PADDING_LEFT = 80;
export const TIMELINE_PADDING_RIGHT = 140;
export const BASE_PX_PER_MINUTE = 3.2; // 192px per hour
export const MIN_ZOOM = 0.55;
export const MAX_ZOOM = 1.45;

export const NODE_WIDTH = 188;
export const NODE_HEIGHT = 76;
export const NODE_TITLE_BAR_HEIGHT = 26;
export const ANCHOR_OFFSET_FROM_TOP = NODE_HEIGHT - NODE_TITLE_BAR_HEIGHT / 2; // 63px -> aligns track with center of bottom title bar
export const MAIN_TRACK_Y = 104;
export const BRANCH_ROW_PITCH = 94;
export const BRANCH_TRUNK_OFFSET_X = 24;
export const BRANCH_CARD_OFFSET_X = 52;
export const MIN_NODE_GAP = 26;

export const EMPTY_GHOST_MINUTES = [9 * 60, 14 * 60, 20 * 60] as const;

export function timelineItemId(ref: TimelineItemRef): string {
  switch (ref.kind) {
    case "manual":
      return `manual:${ref.todoId}`;
    case "subject":
      return `subject:${ref.scopeId}:${ref.subject}`;
    case "english":
      return "english";
    case "english-skill":
      return `english-skill:${ref.skillKey}`;
  }
}

export function clampMinute(minute: number): number {
  const min = TIMELINE_START_MINUTE;
  const max = TIMELINE_END_MINUTE - 30;
  return Math.max(min, Math.min(max, minute));
}

export function snapMinute(minute: number, step = 30): number {
  const snapped = Math.round(minute / step) * step;
  return clampMinute(snapped);
}

export function formatMinute(minute: number): string {
  const clamped = Math.max(0, Math.min(24 * 60, Math.round(minute)));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function minuteToX(minute: number): number {
  return TIMELINE_PADDING_LEFT + (minute - TIMELINE_START_MINUTE) * BASE_PX_PER_MINUTE;
}

export function xToMinute(x: number): number {
  return TIMELINE_START_MINUTE + (x - TIMELINE_PADDING_LEFT) / BASE_PX_PER_MINUTE;
}

export function periodForMinute(minute: number): TimelinePeriodId {
  if (minute < 12 * 60) return "morning";
  if (minute < 18 * 60) return "afternoon";
  return "evening";
}

export function buildBranchPath(
  trunkX: number,
  startY: number,
  targetX: number,
  targetY: number,
): string {
  const corner = Math.min(6, Math.max(0, targetX - trunkX), Math.max(0, targetY - startY));
  if (corner <= 0) {
    return `M ${trunkX} ${startY} L ${trunkX} ${targetY} L ${targetX} ${targetY}`;
  }
  return `M ${trunkX} ${startY} L ${trunkX} ${targetY - corner} Q ${trunkX} ${targetY} ${trunkX + corner} ${targetY} L ${targetX} ${targetY}`;
}

/**
 * Compute deterministic, overlap-free Fate's Atlas coordinates for main-track nodes
 * and their hanging branch sub-nodes.
 */
export function computeTimelineLayout(nodes: readonly TimelineNode[]): TimelineLayout {
  const mainNodes = nodes
    .filter((n) => n.parentId === null)
    .slice()
    .sort((a, b) => a.minuteOfDay - b.minuteOfDay || a.id.localeCompare(b.id));

  const mainIds = new Set(mainNodes.map((n) => n.id));
  const branchesByParent = new Map<string, TimelineNode[]>();

  for (const node of nodes) {
    if (node.parentId && mainIds.has(node.parentId)) {
      const list = branchesByParent.get(node.parentId) ?? [];
      list.push(node);
      branchesByParent.set(node.parentId, list);
    }
  }
  for (const list of branchesByParent.values()) {
    list.sort((a, b) => a.branchOrder - b.branchOrder || a.id.localeCompare(b.id));
  }

  const positioned: PositionedTimelineNode[] = [];
  const nodeById = new Map<string, PositionedTimelineNode>();
  const connectors: TimelineConnector[] = [];

  let prevRight = -Infinity;
  let prevBranchRight = -Infinity;
  let maxRight = TIMELINE_PADDING_LEFT + TIMELINE_TOTAL_MINUTES * BASE_PX_PER_MINUTE;
  let maxBranches = 0;

  for (const main of mainNodes) {
    const branches = branchesByParent.get(main.id) ?? [];
    const anchorX = minuteToX(clampMinute(main.minuteOfDay));
    let x = anchorX;
    if (x < prevRight + MIN_NODE_GAP) {
      x = prevRight + MIN_NODE_GAP;
    }
    if (branches.length > 0 && x + BRANCH_CARD_OFFSET_X < prevBranchRight + MIN_NODE_GAP) {
      x = prevBranchRight + MIN_NODE_GAP - BRANCH_CARD_OFFSET_X;
    }

    const y = MAIN_TRACK_Y - ANCHOR_OFFSET_FROM_TOP;
    const item: PositionedTimelineNode = {
      node: main,
      x,
      y,
      trackY: MAIN_TRACK_Y,
      anchorX,
      isBranch: false,
      branchDepth: 0,
    };
    positioned.push(item);
    nodeById.set(main.id, item);

    prevRight = x + NODE_WIDTH;
    maxRight = Math.max(maxRight, prevRight + TIMELINE_PADDING_RIGHT);

    if (branches.length > 0) {
      maxBranches = Math.max(maxBranches, branches.length);
      const trunkX = x + BRANCH_TRUNK_OFFSET_X;
      const branchX = x + BRANCH_CARD_OFFSET_X;
      prevBranchRight = Math.max(prevBranchRight, branchX + NODE_WIDTH);
      maxRight = Math.max(maxRight, branchX + NODE_WIDTH + TIMELINE_PADDING_RIGHT);

      branches.forEach((branch, index) => {
        const trackY = MAIN_TRACK_Y + BRANCH_ROW_PITCH * (index + 1);
        const branchY = trackY - ANCHOR_OFFSET_FROM_TOP;
        const bItem: PositionedTimelineNode = {
          node: branch,
          x: branchX,
          y: branchY,
          trackY,
          anchorX: trunkX,
          isBranch: true,
          branchDepth: index + 1,
        };
        positioned.push(bItem);
        nodeById.set(branch.id, bItem);

        connectors.push({
          id: `branch:${main.id}:${branch.id}`,
          kind: "branch",
          parentId: main.id,
          nodeId: branch.id,
          path: buildBranchPath(trunkX, MAIN_TRACK_Y, branchX, trackY),
        });
      });
    }
  }

  // Main track spine connectors between consecutive main nodes
  const positionedMain = positioned.filter((n) => !n.isBranch);
  for (let i = 0; i < positionedMain.length - 1; i++) {
    const a = positionedMain[i];
    const b = positionedMain[i + 1];
    connectors.push({
      id: `main:${a.node.id}:${b.node.id}`,
      kind: "main",
      nodeId: b.node.id,
      path: `M ${a.x + NODE_WIDTH} ${MAIN_TRACK_Y} L ${b.x} ${MAIN_TRACK_Y}`,
    });
  }

  const baseWidth =
    TIMELINE_PADDING_LEFT + TIMELINE_TOTAL_MINUTES * BASE_PX_PER_MINUTE + TIMELINE_PADDING_RIGHT;
  const width = Math.max(baseWidth, maxRight);
  const height = Math.max(256, MAIN_TRACK_Y + (maxBranches + 1) * BRANCH_ROW_PITCH + 68);

  return {
    width,
    height,
    mainTrackY: MAIN_TRACK_Y,
    nodes: positioned,
    nodeById,
    connectors,
    maxBranches,
  };
}

/**
 * Resolve a pointer world coordinate over the timeline canvas into either
 * a main-track time slot or a hanging branch under an existing main node.
 */
export function computeDropTarget(
  worldX: number,
  worldY: number,
  layout: TimelineLayout,
  draggedNodeId: string | null,
  zoom: number,
): TimelineDropTarget {
  const draggedHasBranches =
    draggedNodeId !== null &&
    layout.nodes.some((n) => n.isBranch && n.node.parentId === draggedNodeId);

  // Check if dropping in branch zone below an existing main node (when dragged node itself has no branches)
  if (!draggedHasBranches && worldY > MAIN_TRACK_Y + 26) {
    let bestParent: PositionedTimelineNode | null = null;
    let bestDist = Infinity;

    for (const candidate of layout.nodes) {
      if (candidate.isBranch) continue;
      if (candidate.node.id === draggedNodeId) continue;
      const minHitX = candidate.x - 18;
      const maxHitX = candidate.x + BRANCH_CARD_OFFSET_X + NODE_WIDTH + 24;
      if (worldX < minHitX || worldX > maxHitX) continue;
      const center = candidate.x + NODE_WIDTH / 2 + 20;
      const dist = Math.abs(worldX - center);
      if (dist < bestDist) {
        bestDist = dist;
        bestParent = candidate;
      }
    }

    if (bestParent) {
      const siblings = layout.nodes.filter(
        (n) => n.isBranch && n.node.parentId === bestParent.node.id && n.node.id !== draggedNodeId,
      );
      const rawOrder = Math.round((worldY - (MAIN_TRACK_Y + BRANCH_ROW_PITCH)) / BRANCH_ROW_PITCH);
      const branchOrder = Math.max(0, Math.min(siblings.length, rawOrder));
      const trackY = MAIN_TRACK_Y + BRANCH_ROW_PITCH * (branchOrder + 1);
      const trunkX = bestParent.x + BRANCH_TRUNK_OFFSET_X;
      const x = bestParent.x + BRANCH_CARD_OFFSET_X;
      return {
        mode: "branch",
        parentId: bestParent.node.id,
        branchOrder,
        trunkX,
        x,
        y: trackY - ANCHOR_OFFSET_FROM_TOP,
        trackY,
      };
    }
  }

  // Otherwise snap cleanly onto the main horizontal time axis
  const step = zoom >= 1.15 ? 15 : 30;
  const minuteOfDay = snapMinute(xToMinute(worldX), step);
  const x = minuteToX(minuteOfDay);
  return {
    mode: "main",
    minuteOfDay,
    x,
    y: MAIN_TRACK_Y - ANCHOR_OFFSET_FROM_TOP,
    trackY: MAIN_TRACK_Y,
  };
}
