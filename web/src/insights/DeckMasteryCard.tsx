import React from "react";
import { GraduationCap } from "lucide-react";
import type { DeckProgressItem, InsightsSnapshot } from "./types";

export interface DeckMasteryCardProps {
  summary: InsightsSnapshot["cardsSummary"];
  decks: readonly DeckProgressItem[];
}

export const DeckMasteryCard: React.FC<DeckMasteryCardProps> = ({ summary, decks }) => {
  const total = Math.max(1, summary.totalCards);
  const masteredPct = Math.round((summary.masteredCount / total) * 100);
  const masteredWidth = (summary.masteredCount / total) * 100;
  const learningWidth = (summary.learningCount / total) * 100;

  return (
    <section
      className="mw-ins-card mw-ins-mastery-card"
      aria-label="知识卡片"
      data-testid="insights-cards-mastery"
    >
      <header className="mw-ins-stat-top">
        <div className="mw-ins-title-with-icon">
          <GraduationCap
            size={16}
            strokeWidth={1.6}
            className="mw-ins-icon is-brand"
            aria-hidden="true"
          />
          <h2>知识卡片</h2>
        </div>

        <div className="mw-ins-head-badges">
          <span className="mw-ins-chip">
            待练 <strong>{summary.dueToday}</strong>
          </span>
          {summary.overdueCount > 0 ? (
            <span className="mw-ins-pill is-wait">逾期 {summary.overdueCount}</span>
          ) : null}
        </div>
      </header>

      <div className="mw-ins-stat-kpi">
        <strong className="mw-ins-stat-num">{masteredPct}%</strong>
        <span className="mw-ins-stat-unit">
          {summary.masteredCount} / {summary.totalCards} 已掌握
        </span>
      </div>

      <div className="mw-ins-bar is-lg" aria-hidden="true">
        {masteredWidth > 0 ? (
          <span
            className="mw-ins-bar-fill is-brand is-lead"
            style={{ width: `${masteredWidth}%` }}
          />
        ) : null}
        {learningWidth > 0 ? (
          <span
            className={`mw-ins-bar-fill is-wait ${masteredWidth <= 0 ? "is-lead" : ""}`}
            style={{ width: `${learningWidth}%` }}
          />
        ) : null}
      </div>

      <div className="mw-ins-breakdown-strip">
        <span className="mw-ins-breakdown-item">
          <span className="mw-ins-swatch is-brand" aria-hidden="true" />
          <span className="mw-ins-breakdown-label">已掌握</span>
          <strong>{summary.masteredCount}</strong>
        </span>
        <span className="mw-ins-breakdown-item">
          <span className="mw-ins-swatch is-wait" aria-hidden="true" />
          <span className="mw-ins-breakdown-label">学习中</span>
          <strong>{summary.learningCount}</strong>
        </span>
        <span className="mw-ins-breakdown-item">
          <span className="mw-ins-swatch is-unseen" aria-hidden="true" />
          <span className="mw-ins-breakdown-label">未开始</span>
          <strong>{summary.unseenCount}</strong>
        </span>
      </div>

      <div className="mw-ins-list-section">
        {decks.map((deck, idx) => {
          const deckTotal = Math.max(1, deck.totalCards);
          const mWidth = (deck.masteredCount / deckTotal) * 100;
          const lWidth = (deck.learningCount / deckTotal) * 100;
          return (
            <div
              key={deck.deckPath}
              className="mw-ins-progress-row"
              style={{ "--row-i": idx } as React.CSSProperties}
            >
              <div className="mw-ins-progress-row-top">
                <span className="mw-ins-row-name">{deck.name}</span>
                <span className="mw-ins-row-metric">
                  <strong>{deck.masteredCount}</strong>/{deck.totalCards}
                </span>
              </div>
              <div className="mw-ins-bar" aria-hidden="true">
                {mWidth > 0 ? (
                  <span
                    className="mw-ins-bar-fill is-brand is-lead"
                    style={{ width: `${mWidth}%` }}
                  />
                ) : null}
                {lWidth > 0 ? (
                  <span
                    className={`mw-ins-bar-fill is-wait ${mWidth <= 0 ? "is-lead" : ""}`}
                    style={{ width: `${lWidth}%` }}
                  />
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
};
