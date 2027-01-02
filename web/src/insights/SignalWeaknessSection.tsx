import React from "react";
import { Crosshair } from "lucide-react";
import type { SignalCategory, SignalDiagnosticsSnapshot } from "./types";

export interface SignalWeaknessSectionProps {
  signals: SignalDiagnosticsSnapshot;
}

const CATEGORY_LABELS: Record<SignalCategory, string> = {
  signal: "漏信号",
  precondition: "漏前提",
  execution: "断执行",
  memory: "记忆",
};

const CATEGORY_TONES: Record<SignalCategory, string> = {
  signal: "is-bad",
  precondition: "is-wait",
  execution: "is-brand",
  memory: "is-muted",
};

function formatRate(rate: number | null): string {
  if (rate === null || !Number.isFinite(rate)) return "–";
  const pct = rate <= 1 ? Math.round(rate * 100) : Math.round(rate);
  return `${Math.max(0, Math.min(100, pct))}%`;
}

export const SignalWeaknessSection: React.FC<SignalWeaknessSectionProps> = ({ signals }) => {
  const { transferMetrics, signalClusters, mistakeReasons, weakKnowledgeLinks, deckWeaknesses } =
    signals;

  const topClusters = signalClusters.slice(0, 6);
  const topReasons = mistakeReasons.slice(0, 6);
  const topLinks = weakKnowledgeLinks.slice(0, 6);
  const topDecks = deckWeaknesses.filter((d) => d.mistakeCount > 0).slice(0, 6);

  const maxClusterCount = Math.max(1, ...topClusters.map((c) => c.mistakeCount));
  const maxReasonCount = Math.max(1, ...topReasons.map((r) => r.count));

  const hasTransfer =
    transferMetrics.unfamiliarFirstAttempts > 0 || transferMetrics.variantFirstAttempts > 0;

  return (
    <section
      className="mw-ins-card mw-ins-signal-card"
      aria-label="解题信号与薄弱前提"
      data-testid="insights-signal-weakness"
    >
      <header className="mw-ins-stat-top">
        <div className="mw-ins-title-with-icon">
          <Crosshair
            size={16}
            strokeWidth={1.6}
            className="mw-ins-icon is-brand"
            aria-hidden="true"
          />
          <h2>解题信号与薄弱前提</h2>
        </div>

        <div className="mw-ins-head-badges">
          {transferMetrics.unfamiliarFirstAttempts > 0 ? (
            <span className="mw-ins-chip">
              陌生首作 <strong>{formatRate(transferMetrics.unfamiliarTransferRate)}</strong>
            </span>
          ) : null}
          {transferMetrics.variantFirstAttempts > 0 ? (
            <span className="mw-ins-chip">
              变式迁移 <strong>{formatRate(transferMetrics.variantTransferRate)}</strong>
            </span>
          ) : null}
          {transferMetrics.hintDependencyRate !== null && signals.totalAttempts > 0 ? (
            <span className="mw-ins-chip">
              提示依赖 <strong>{formatRate(transferMetrics.hintDependencyRate)}</strong>
            </span>
          ) : null}
          {!hasTransfer && signals.totalMistakes > 0 ? (
            <span className="mw-ins-count">{signals.totalMistakes}</span>
          ) : null}
        </div>
      </header>

      <div className="mw-ins-cause-columns">
        {/* Left column: Cross-question signal & precondition mistake clusters */}
        <div className="mw-ins-cause-col">
          <div className="mw-ins-cause-col-head">
            <h3>错因聚类</h3>
            <span className="mw-ins-count">{signals.totalMistakes}</span>
          </div>

          {topClusters.length > 0 ? (
            <div className="mw-ins-cause-list">
              {topClusters.map((cluster, idx) => {
                const isTop = idx === 0;
                const tone = CATEGORY_TONES[cluster.signalCategory] ?? "is-brand";
                return (
                  <div
                    key={cluster.id}
                    style={{ "--row-i": idx } as React.CSSProperties}
                    className="mw-ins-progress-row"
                  >
                    <div className="mw-ins-progress-row-top">
                      <span className="mw-ins-row-name-group">
                        <span className={`mw-ins-row-name ${isTop ? "is-top" : ""}`}>
                          {cluster.deck || cluster.subject} · {cluster.reason}
                        </span>
                        <span
                          className={`mw-ins-pill ${
                            cluster.signalCategory === "signal"
                              ? "is-bad"
                              : cluster.signalCategory === "precondition"
                                ? "is-wait"
                                : "is-ok"
                          }`}
                        >
                          {CATEGORY_LABELS[cluster.signalCategory]}
                        </span>
                      </span>
                      <span className="mw-ins-row-metric">
                        <strong>{cluster.mistakeCount}</strong>
                        <span className="mw-ins-row-share">
                          {cluster.activeMistakeQuestions} 题
                        </span>
                      </span>
                    </div>
                    <div className="mw-ins-bar" aria-hidden="true">
                      <span
                        className={`mw-ins-bar-fill ${isTop ? tone : "is-muted"} is-lead`}
                        style={{ width: `${(cluster.mistakeCount / maxClusterCount) * 100}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          ) : topReasons.length > 0 ? (
            <div className="mw-ins-cause-list">
              {topReasons.map((item, idx) => (
                <div
                  key={item.reason}
                  style={{ "--row-i": idx } as React.CSSProperties}
                  className="mw-ins-progress-row"
                >
                  <div className="mw-ins-progress-row-top">
                    <span className="mw-ins-row-name-group">
                      <span className={`mw-ins-row-name ${idx === 0 ? "is-top" : ""}`}>
                        {item.reason}
                      </span>
                      <span className="mw-ins-chip">{CATEGORY_LABELS[item.signalCategory]}</span>
                    </span>
                    <span className="mw-ins-row-metric">
                      <strong>{item.count}</strong>
                      <span className="mw-ins-row-share">{item.sharePercent}%</span>
                    </span>
                  </div>
                  <div className="mw-ins-bar" aria-hidden="true">
                    <span
                      className={`mw-ins-bar-fill ${idx === 0 ? "is-brand" : "is-muted"} is-lead`}
                      style={{ width: `${(item.count / maxReasonCount) * 100}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="mw-ins-empty-inline">暂无错题信号</p>
          )}
        </div>

        {/* Right column: Weak knowledge preconditions or weak decks */}
        <div className="mw-ins-cause-col">
          <div className="mw-ins-cause-col-head">
            <h3>{topLinks.length > 0 ? "薄弱知识点" : "薄弱题组"}</h3>
            <span className="mw-ins-count">
              {topLinks.length > 0 ? topLinks.length : topDecks.length}
            </span>
          </div>

          {topLinks.length > 0 ? (
            <div className="mw-ins-cause-list">
              {topLinks.map((item, idx) => {
                const isTop = idx === 0;
                const pct = Math.max(
                  0,
                  Math.min(
                    100,
                    Math.round(item.errorRate <= 1 ? item.errorRate * 100 : item.errorRate),
                  ),
                );
                return (
                  <div
                    key={item.link}
                    style={{ "--row-i": idx } as React.CSSProperties}
                    className="mw-ins-progress-row"
                  >
                    <div className="mw-ins-progress-row-top">
                      <span className="mw-ins-row-name-group">
                        <span className={`mw-ins-row-name ${isTop ? "is-top" : ""}`}>
                          {item.link}
                        </span>
                        {item.topReasons[0] ? (
                          <span className="mw-ins-chip">{item.topReasons[0]}</span>
                        ) : null}
                      </span>
                      <span className="mw-ins-row-metric">
                        <strong>{item.mistakeCount}</strong>/{item.attemptCount}
                        <span className="mw-ins-row-share">{pct}%</span>
                      </span>
                    </div>
                    <div className="mw-ins-bar" aria-hidden="true">
                      <span
                        className={`mw-ins-bar-fill ${isTop ? "is-wait" : "is-muted"} is-lead`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          ) : topDecks.length > 0 ? (
            <div className="mw-ins-cause-list">
              {topDecks.map((item, idx) => {
                const isTop = idx === 0;
                const pct = Math.max(
                  0,
                  Math.min(
                    100,
                    Math.round(item.errorRate <= 1 ? item.errorRate * 100 : item.errorRate),
                  ),
                );
                return (
                  <div
                    key={item.sourcePath}
                    style={{ "--row-i": idx } as React.CSSProperties}
                    className="mw-ins-progress-row"
                  >
                    <div className="mw-ins-progress-row-top">
                      <span className="mw-ins-row-name-group">
                        <span className={`mw-ins-row-name ${isTop ? "is-top" : ""}`}>
                          {item.deck}
                        </span>
                        {item.topReason ? (
                          <span className="mw-ins-chip">{item.topReason}</span>
                        ) : null}
                      </span>
                      <span className="mw-ins-row-metric">
                        <strong>{item.mistakeCount}</strong>/{item.attemptCount}
                        <span className="mw-ins-row-share">{pct}%</span>
                      </span>
                    </div>
                    <div className="mw-ins-bar" aria-hidden="true">
                      <span
                        className={`mw-ins-bar-fill ${isTop ? "is-wait" : "is-muted"} is-lead`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="mw-ins-empty-inline">暂无薄弱记录</p>
          )}
        </div>
      </div>

      {hasTransfer ? (
        <footer className="mw-ins-card-foot">
          <div className="mw-ins-readout is-spread">
            <span>
              陌生题首作独立通过{" "}
              <strong>
                {transferMetrics.unfamiliarIndependentCorrect}/
                {transferMetrics.unfamiliarFirstAttempts}
              </strong>
            </span>
            {transferMetrics.variantFirstAttempts > 0 ? (
              <span>
                变式首作独立通过{" "}
                <strong>
                  {transferMetrics.variantIndependentCorrect}/{transferMetrics.variantFirstAttempts}
                </strong>
              </span>
            ) : null}
          </div>
        </footer>
      ) : null}
    </section>
  );
};
