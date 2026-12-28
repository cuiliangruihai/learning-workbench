import { resolveSubjectGraph } from "./roadmap";
import type { LearningRoadmap, RoadmapEdgeType, RoadmapMilestone } from "./types";

export interface FixedNodePos {
  milestone: RoadmapMilestone;
  x: number;
  y: number;
  degree: number;
}

export interface FixedEdgePos {
  id: string;
  from: FixedNodePos;
  to: FixedNodePos;
  type: RoadmapEdgeType;
}

export interface FixedGraphLayout {
  nodes: FixedNodePos[];
  edges: FixedEdgePos[];
  width: number;
  height: number;
}

const WIDTH = 780;
const HEIGHT = 420;
const PAD_X = 64;
const PAD_TOP = 52;
const PAD_BOTTOM = 62;

/**
 * Orderly, Obsidian-styled fixed lattice layout.
 * Columns come from prerequisite depth (left -> right); rows are centered evenly
 * and lightly ordered by neighbor barycenter so dots align cleanly with few crossings.
 */
export function computeFixedGraphLayout(roadmap: LearningRoadmap): FixedGraphLayout {
  const { groups, edges: rawEdges } = resolveSubjectGraph(roadmap);
  const allNodes = groups.flatMap((g) => g.nodes);
  if (allNodes.length === 0) {
    return { nodes: [], edges: [], width: WIDTH, height: HEIGHT };
  }

  const byId = new Map(allNodes.map((n) => [n.id, n]));
  const origOrder = new Map(allNodes.map((n, i) => [n.id, i]));
  const clusterOrder = new Map<string, number>();
  groups.forEach((g, idx) => {
    for (const n of g.nodes) clusterOrder.set(n.id, idx);
  });

  const validEdges = rawEdges.filter((e) => byId.has(e.from) && byId.has(e.to) && e.from !== e.to);
  const degree = new Map<string, number>();
  const prereqParents = new Map<string, string[]>();
  const allNeighbors = new Map<string, string[]>();
  for (const n of allNodes) {
    degree.set(n.id, 0);
    prereqParents.set(n.id, []);
    allNeighbors.set(n.id, []);
  }
  for (const e of validEdges) {
    degree.set(e.from, (degree.get(e.from) ?? 0) + 1);
    degree.set(e.to, (degree.get(e.to) ?? 0) + 1);
    allNeighbors.get(e.from)!.push(e.to);
    allNeighbors.get(e.to)!.push(e.from);
    if (e.type === "prerequisite") {
      prereqParents.get(e.to)!.push(e.from);
    }
  }

  // Compute longest prerequisite depth with cycle safety.
  const depthMemo = new Map<string, number>();
  const visiting = new Set<string>();
  function getDepth(id: string): number {
    if (depthMemo.has(id)) return depthMemo.get(id)!;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const parents = prereqParents.get(id) ?? [];
    const d = parents.length ? Math.max(...parents.map((p) => getDepth(p) + 1)) : 0;
    visiting.delete(id);
    depthMemo.set(id, d);
    return d;
  }

  const colById = new Map<string, number>();
  for (const n of allNodes) colById.set(n.id, getDepth(n.id));

  // Place equivalence peers in the same cluster left-to-right, then relax prerequisite edges
  // so every dependent stays strictly to the right of all its prerequisites.
  for (let pass = 0; pass < allNodes.length; pass++) {
    let changed = false;
    for (const e of validEdges) {
      if (e.type !== "equivalence") continue;
      const toParents = prereqParents.get(e.to) ?? [];
      if (
        toParents.length === 0 &&
        (clusterOrder.get(e.from) ?? -1) === (clusterOrder.get(e.to) ?? -2)
      ) {
        const nextCol = (colById.get(e.from) ?? 0) + 1;
        if (nextCol > (colById.get(e.to) ?? 0)) {
          colById.set(e.to, nextCol);
          changed = true;
        }
      }
    }
    for (const e of validEdges) {
      if (e.type !== "prerequisite") continue;
      const nextCol = (colById.get(e.from) ?? 0) + 1;
      if (nextCol > (colById.get(e.to) ?? 0)) {
        colById.set(e.to, nextCol);
        changed = true;
      }
    }
    if (!changed) break;
  }

  // Compact column indices cleanly into 0..colCount-1.
  const usedCols = Array.from(new Set(colById.values())).sort((a, b) => a - b);
  const colRank = new Map(usedCols.map((c, idx) => [c, idx]));
  const colCount = usedCols.length;

  const columns: RoadmapMilestone[][] = Array.from({ length: colCount }, () => []);
  for (const n of allNodes) {
    columns[colRank.get(colById.get(n.id) ?? 0)!].push(n);
  }

  // Initial deterministic sort within each column by cluster order, then original order.
  for (const col of columns) {
    col.sort(
      (a, b) =>
        (clusterOrder.get(a.id) ?? 0) - (clusterOrder.get(b.id) ?? 0) ||
        (origOrder.get(a.id) ?? 0) - (origOrder.get(b.id) ?? 0),
    );
  }

  // Light barycenter passes keep connected nodes vertically aligned and cut diagonal crossings.
  const rowPos = new Map<string, number>();
  const syncRowPos = () => {
    for (const col of columns) {
      const n = col.length;
      col.forEach((node, idx) => {
        rowPos.set(node.id, n === 1 ? 0.5 : (idx + 0.5) / n);
      });
    }
  };
  syncRowPos();

  for (let pass = 0; pass < 4; pass++) {
    const order =
      pass % 2 === 0
        ? Array.from({ length: colCount }, (_, i) => i)
        : Array.from({ length: colCount }, (_, i) => colCount - 1 - i);
    for (const cIdx of order) {
      const col = columns[cIdx];
      if (col.length <= 1) continue;
      col.sort((a, b) => {
        const score = (id: string) => {
          const nb = allNeighbors.get(id) ?? [];
          const other = nb.filter((nid) => colRank.get(colById.get(nid) ?? 0) !== cIdx);
          if (!other.length) return rowPos.get(id) ?? 0.5;
          return other.reduce((sum, nid) => sum + (rowPos.get(nid) ?? 0.5), 0) / other.length;
        };
        const diff = score(a.id) - score(b.id);
        if (Math.abs(diff) > 0.001) return diff;
        return (origOrder.get(a.id) ?? 0) - (origOrder.get(b.id) ?? 0);
      });
      syncRowPos();
    }
  }

  // Snap nodes onto exact evenly-spaced columns and centered symmetric rows.
  const availW = WIDTH - PAD_X * 2;
  const availH = HEIGHT - PAD_TOP - PAD_BOTTOM;
  const maxRows = Math.max(...columns.map((c) => c.length));
  const rowGap = maxRows <= 1 ? 0 : Math.min(96, availH / (maxRows - 1));
  const midY = PAD_TOP + availH / 2;

  const posById = new Map<string, FixedNodePos>();
  const nodes: FixedNodePos[] = [];
  columns.forEach((col, cIdx) => {
    const x = colCount === 1 ? WIDTH / 2 : PAD_X + (cIdx / (colCount - 1)) * availW;
    const totalH = (col.length - 1) * rowGap;
    col.forEach((milestone, rIdx) => {
      const y = col.length === 1 ? midY : midY - totalH / 2 + rIdx * rowGap;
      const item: FixedNodePos = {
        milestone,
        x: Math.round(x * 10) / 10,
        y: Math.round(y * 10) / 10,
        degree: degree.get(milestone.id) ?? 0,
      };
      posById.set(milestone.id, item);
      nodes.push(item);
    });
  });

  const edges: FixedEdgePos[] = validEdges.map((e) => ({
    id: `${e.type}:${e.from}-${e.to}`,
    from: posById.get(e.from)!,
    to: posById.get(e.to)!,
    type: e.type,
  }));

  return { nodes, edges, width: WIDTH, height: HEIGHT };
}
