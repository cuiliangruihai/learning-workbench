import React, { useMemo } from "react";
import { ChevronRight } from "lucide-react";
import { resolveSubjectGraph } from "../roadmap";
import type { LearningRoadmap, RoadmapMilestone } from "../types";

interface SubjectGraphProps {
  roadmap: LearningRoadmap;
  onSelectNode: (milestone: RoadmapMilestone) => void;
}

function padIndex(idx: number): string {
  return String(idx + 1).padStart(2, "0");
}

/** Flat chapter list grouped directly on the page background with hairline dividers. */
export const SubjectGraph: React.FC<SubjectGraphProps> = ({ roadmap, onSelectNode }) => {
  const { groups } = useMemo(() => resolveSubjectGraph(roadmap), [roadmap]);

  return (
    <div className="pw-ch-list" data-testid="roadmap-graph">
      {groups.map(({ cluster, nodes }, groupIdx) => {
        const passed = nodes.filter((n) => n.status === "passed").length;
        const total = nodes.filter((n) => n.status !== "skipped").length;
        return (
          <section
            key={cluster.id}
            className="pw-ch-group"
            aria-label={cluster.title || roadmap.title}
          >
            {cluster.title ? (
              <div className="pw-ch-head">
                <div className="pw-ch-head-main">
                  <span className="pw-ch-num" aria-hidden="true">
                    {padIndex(groupIdx)}
                  </span>
                  <h3 className="pw-ch-title">{cluster.title}</h3>
                </div>
                <span className="pw-ch-count">
                  {passed}/{total}
                </span>
              </div>
            ) : null}

            <div className="pw-ch-rows">
              {nodes.map((node) => (
                <button
                  key={node.id}
                  type="button"
                  data-testid={`roadmap-node-${node.id}`}
                  className={`pw-ch-row is-status-${node.status}`}
                  onClick={() => onSelectNode(node)}
                >
                  <span className="pw-ch-dot" aria-hidden="true" />
                  <span className="pw-ch-row-title">{node.title}</span>
                  <ChevronRight size={15} className="pw-ch-arrow" aria-hidden="true" />
                </button>
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
};

/** Compact chapter-index preview for subject overview cards. */
export const SubjectGraphPreview: React.FC<{ roadmap: LearningRoadmap }> = ({ roadmap }) => {
  const { groups } = useMemo(() => resolveSubjectGraph(roadmap), [roadmap]);
  const hasChapters = groups.some((g) => Boolean(g.cluster.title));

  if (!hasChapters) {
    const items = groups[0]?.nodes ?? [];
    const shown = items.slice(0, 4);
    const rest = items.length - shown.length;
    return (
      <div className="pw-ch-preview">
        {shown.map((node) => (
          <div key={node.id} className={`pw-ch-pv-row is-status-${node.status}`}>
            <span className="pw-ch-dot" aria-hidden="true" />
            <span className="pw-ch-pv-title">{node.title}</span>
          </div>
        ))}
        {rest > 0 ? <div className="pw-ch-pv-more">另 {rest} 节</div> : null}
      </div>
    );
  }

  const shown = groups.slice(0, 4);
  const rest = groups.length - shown.length;

  return (
    <div className="pw-ch-preview">
      {shown.map(({ cluster, nodes }, idx) => {
        const passed = nodes.filter((n) => n.status === "passed").length;
        const total = nodes.filter((n) => n.status !== "skipped").length;
        const hasActive = nodes.some((n) => n.status === "active");
        const hasStuck = nodes.some((n) => n.status === "stuck");
        const allPassed = total > 0 && passed === total;
        const status = hasStuck ? "stuck" : hasActive ? "active" : allPassed ? "passed" : "pending";
        return (
          <div key={cluster.id} className={`pw-ch-pv-row is-status-${status}`}>
            <span className="pw-ch-pv-num" aria-hidden="true">
              {padIndex(idx)}
            </span>
            <span className="pw-ch-pv-title">{cluster.title}</span>
            <span className="pw-ch-pv-count">
              {passed}/{total}
            </span>
          </div>
        );
      })}
      {rest > 0 ? <div className="pw-ch-pv-more">另 {rest} 章</div> : null}
    </div>
  );
};
