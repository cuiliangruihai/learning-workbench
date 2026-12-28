import React, { useMemo, useState } from "react";
import { computeFixedGraphLayout } from "../obsidianLayout";
import type { LearningRoadmap, RoadmapMilestone } from "../types";

interface SubjectGraphProps {
  roadmap: LearningRoadmap;
  onSelectNode: (milestone: RoadmapMilestone) => void;
}

function nodeRadius(degree: number): number {
  return Math.min(8.5, 4.8 + degree * 0.65);
}

/**
 * Obsidian-inspired constellation graph with completely fixed deterministic positions.
 * Hovering or focusing a dot highlights its direct neighbors and straight links.
 */
export const SubjectGraph: React.FC<SubjectGraphProps> = ({ roadmap, onSelectNode }) => {
  const layout = useMemo(() => computeFixedGraphLayout(roadmap), [roadmap]);
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  const neighbors = useMemo(() => {
    const set = new Set<string>();
    if (!hoveredId) return set;
    set.add(hoveredId);
    for (const e of layout.edges) {
      if (e.from.milestone.id === hoveredId) set.add(e.to.milestone.id);
      if (e.to.milestone.id === hoveredId) set.add(e.from.milestone.id);
    }
    return set;
  }, [hoveredId, layout.edges]);

  const hasHover = Boolean(hoveredId);

  return (
    <div className={`pw-og-stage${hasHover ? " has-hover" : ""}`} data-testid="roadmap-graph">
      <svg
        className="pw-og-svg"
        viewBox={`0 0 ${layout.width} ${layout.height}`}
        role="img"
        aria-label={`${roadmap.title}知识图谱`}
      >
        <g className="pw-og-edges">
          {layout.edges.map((edge) => {
            const connected =
              hasHover &&
              (edge.from.milestone.id === hoveredId || edge.to.milestone.id === hoveredId);
            return (
              <line
                key={edge.id}
                x1={edge.from.x}
                y1={edge.from.y}
                x2={edge.to.x}
                y2={edge.to.y}
                className={`pw-og-edge${edge.type === "equivalence" ? " is-equivalence" : ""}${connected ? " is-highlighted" : ""}`}
              />
            );
          })}
        </g>

        <g className="pw-og-nodes">
          {layout.nodes.map((node) => {
            const { milestone, degree } = node;
            const r = nodeRadius(degree);
            const isHovered = hoveredId === milestone.id;
            const isNeighbor = neighbors.has(milestone.id);
            const classes = [
              "pw-og-node",
              `is-status-${milestone.status}`,
              isHovered ? "is-hovered" : "",
              hasHover && !isNeighbor ? "is-dimmed" : "",
              hasHover && isNeighbor && !isHovered ? "is-neighbor" : "",
            ]
              .filter(Boolean)
              .join(" ");

            return (
              <g
                key={milestone.id}
                role="button"
                tabIndex={0}
                aria-label={milestone.title}
                data-testid={`roadmap-node-${milestone.id}`}
                className={classes}
                transform={`translate(${node.x}, ${node.y})`}
                onMouseEnter={() => setHoveredId(milestone.id)}
                onMouseLeave={() => setHoveredId((prev) => (prev === milestone.id ? null : prev))}
                onFocus={() => setHoveredId(milestone.id)}
                onBlur={() => setHoveredId((prev) => (prev === milestone.id ? null : prev))}
                onClick={() => onSelectNode(milestone)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelectNode(milestone);
                  }
                }}
              >
                <title>{milestone.title}</title>
                <circle className="pw-og-hit" r={Math.max(16, r + 9)} />
                {milestone.status === "active" || isHovered ? (
                  <circle className="pw-og-halo" r={r + 4.5} />
                ) : null}
                <circle className="pw-og-dot" r={r} />
                <text className="pw-og-label" y={r + 14} textAnchor="middle">
                  {milestone.title}
                </text>
              </g>
            );
          })}
        </g>
      </svg>
    </div>
  );
};

/** Miniature fixed constellation preview for overview cards. */
export const SubjectGraphPreview: React.FC<{ roadmap: LearningRoadmap }> = ({ roadmap }) => {
  const layout = useMemo(() => computeFixedGraphLayout(roadmap), [roadmap]);

  return (
    <svg
      className="pw-og-preview"
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      aria-hidden="true"
    >
      {layout.edges.map((edge) => (
        <line
          key={edge.id}
          x1={edge.from.x}
          y1={edge.from.y}
          x2={edge.to.x}
          y2={edge.to.y}
          className="pw-og-pv-edge"
        />
      ))}
      {layout.nodes.map((node) => (
        <circle
          key={node.milestone.id}
          cx={node.x}
          cy={node.y}
          r={Math.min(18, 9 + node.degree * 1.4)}
          className={`pw-og-pv-dot is-status-${node.milestone.status}`}
        />
      ))}
    </svg>
  );
};
