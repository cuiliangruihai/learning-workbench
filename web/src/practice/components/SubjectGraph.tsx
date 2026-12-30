import React, { useMemo } from "react";
import { ArrowRight, ChevronRight } from "lucide-react";
import { resolveSubjectGraph } from "../roadmap";
import type { LearningRoadmap, RoadmapMilestone } from "../types";

interface SubjectGraphProps {
  roadmap: LearningRoadmap;
  onSelectNode: (milestone: RoadmapMilestone) => void;
}

function padIndex(idx: number): string {
  return String(idx + 1).padStart(2, "0");
}

/** Flat chapter list grouped directly on the page background with optional Day 0 head-to-tail guide. */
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
        const guide = cluster.guide;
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

            {guide ? (
              <div className="pw-ch-guide" data-testid={`chapter-guide-${cluster.id}`}>
                <div className="pw-ch-guide-bounds">
                  <span>
                    <strong>起点</strong> {guide.start}
                  </span>
                  <ArrowRight size={13} className="pw-ch-guide-bounds-sep" aria-hidden="true" />
                  <span>
                    <strong>结束</strong> {guide.end}
                  </span>
                </div>

                <ol
                  className="pw-ch-guide-steps"
                  style={{ "--pw-guide-cols": guide.steps.length } as React.CSSProperties}
                >
                  {guide.steps.map((step, idx) => {
                    const target = step.milestoneId
                      ? milestoneById.get(step.milestoneId)
                      : undefined;
                    const status = target?.status ?? "pending";
                    const displayLabel =
                      status === "passed" && step.passedLabel ? step.passedLabel : step.label;
                    const content = (
                      <>
                        <span className="pw-ch-guide-node-row">
                          <span className={`pw-ch-guide-badge is-status-${status}`}>{idx + 1}</span>
                          {idx < guide.steps.length - 1 ? (
                            <span className="pw-ch-guide-connector" aria-hidden="true" />
                          ) : null}
                        </span>
                        <span className="pw-ch-guide-label">{displayLabel}</span>
                        {step.hint ? <span className="pw-ch-guide-hint">{step.hint}</span> : null}
                      </>
                    );
                    return (
                      <li key={`${cluster.id}-step-${idx}`} className="pw-ch-guide-step-item">
                        {target ? (
                          <button
                            type="button"
                            className={`pw-ch-guide-step is-status-${status}`}
                            data-testid={`chapter-guide-step-${step.milestoneId}`}
                            onClick={() => onSelectNode(target)}
                          >
                            {content}
                          </button>
                        ) : (
                          <div className="pw-ch-guide-step is-static">{content}</div>
                        )}
                      </li>
                    );
                  })}
                </ol>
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
