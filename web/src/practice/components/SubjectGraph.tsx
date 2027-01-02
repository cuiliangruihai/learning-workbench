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

/** Flat chapter title list grouped directly on the page background with hairline dividers. */
export const SubjectGraph: React.FC<SubjectGraphProps> = ({ roadmap, onSelectNode }) => {
  const { groups } = useMemo(() => resolveSubjectGraph(roadmap), [roadmap]);
  const milestoneById = useMemo(
    () => new Map(roadmap.milestones.map((m) => [m.id, m])),
    [roadmap.milestones],
  );

  return (
    <div className="pw-ch-list" data-testid="roadmap-graph">
      {groups.map(({ cluster, nodes }, groupIdx) => {
        const passed = nodes.filter((n) => n.status === "passed").length;
        const total = nodes.filter((n) => n.status !== "skipped").length;
        const rows = cluster.guide
          ? cluster.guide.steps
              .map((step) => {
                const target = step.milestoneId ? milestoneById.get(step.milestoneId) : undefined;
                if (!target) return null;
                return {
                  node: target,
                  label:
                    target.status === "passed" && step.passedLabel ? step.passedLabel : step.label,
                };
              })
              .filter((item): item is { node: RoadmapMilestone; label: string } => item !== null)
          : nodes.map((node) => ({ node, label: node.title }));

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
              {rows.map(({ node, label }) => (
                <button
                  key={node.id}
                  type="button"
                  data-testid={`roadmap-node-${node.id}`}
                  className={`pw-ch-row is-status-${node.status}`}
                  onClick={() => onSelectNode(node)}
                >
                  <span className="pw-ch-dot" aria-hidden="true" />
                  <span className="pw-ch-row-title">{label}</span>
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
