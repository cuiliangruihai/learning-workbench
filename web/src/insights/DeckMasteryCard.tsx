import React from "react";
import { ArrowUpRight, GraduationCap } from "lucide-react";
import type { DeckProgressItem, InsightsSnapshot } from "./types";

export interface DeckMasteryCardProps {
  summary: InsightsSnapshot["cardsSummary"];
  decks: readonly DeckProgressItem[];
  onOpenDeckReview: (deckPath?: string) => void;
}

const RING_R = 40;
const RING_C = 2 * Math.PI * RING_R;

export const DeckMasteryCard: React.FC<DeckMasteryCardProps> = ({
  summary,
  decks,
  onOpenDeckReview,
}) => {
  const total = Math.max(1, summary.totalCards);
  const masteredFrac = summary.masteredCount / total;
  const learningFrac = summary.learningCount / total;
  const masteredPct = Math.round(masteredFrac * 100);

  const masteredLen = masteredFrac * RING_C;
  const learningLen = learningFrac * RING_C;

  return (
    <section
      className="mw-ins-card mw-ins-hero-card"
      aria-label="知识卡片掌握分布"
      data-testid="insights-cards-mastery"
    >
      <header className="mw-ins-card-head">
        <div className="mw-ins-card-title-wrap">
          <div className="mw-ins-title-with-icon">
            <GraduationCap size={15} className="is-card-ink" aria-hidden="true" />
            <h2>知识卡片掌握分布</h2>
          </div>
          <span className="mw-ins-card-sub">
            共 {summary.totalCards} 张 · 今日待刷 <strong>{summary.dueToday}</strong> 张
            {summary.overdueCount > 0 ? `（含逾期 ${summary.overdueCount}）` : ""}
          </span>
        </div>

        <button
          type="button"
          className="mw-ins-action-pill is-card"
          onClick={() => onOpenDeckReview()}
        >
          <span>去刷卡</span>
          <ArrowUpRight size={13} aria-hidden="true" />
        </button>
      </header>

      {/* Donut Summary Row */}
      <div className="mw-ins-donut-row">
        <div className="mw-ins-donut-wrap">
          <svg
            className="mw-ins-donut-svg"
            width="102"
            height="102"
            viewBox="0 0 102 102"
            role="img"
            aria-label={`知识卡已掌握 ${masteredPct}%`}
          >
            {/* Unseen track */}
            <circle cx="51" cy="51" r={RING_R} className="mw-ins-donut-track" />
            {/* Learning segment */}
            {learningLen > 0 && (
              <circle
                cx="51"
                cy="51"
                r={RING_R}
                className="mw-ins-donut-learning"
                strokeDasharray={`${learningLen} ${RING_C}`}
                strokeDashoffset={-masteredLen}
              />
            )}
            {/* Mastered segment */}
            {masteredLen > 0 && (
              <circle
                cx="51"
                cy="51"
                r={RING_R}
                className="mw-ins-donut-mastered"
                strokeDasharray={`${masteredLen} ${RING_C}`}
                strokeDashoffset={0}
              />
            )}
          </svg>
          <div className="mw-ins-donut-center">
            <strong>{masteredPct}%</strong>
            <span>已掌握</span>
          </div>
        </div>

        <div className="mw-ins-donut-stats">
          <div className="mw-ins-donut-stat-row">
            <span className="mw-ins-stat-dot is-mastered" />
            <span className="mw-ins-stat-name">已掌握</span>
            <strong>{summary.masteredCount}</strong>
            <em>张</em>
          </div>
          <div className="mw-ins-donut-stat-row">
            <span className="mw-ins-stat-dot is-learning" />
            <span className="mw-ins-stat-name">学习中</span>
            <strong>{summary.learningCount}</strong>
            <em>张</em>
          </div>
          <div className="mw-ins-donut-stat-row">
            <span className="mw-ins-stat-dot is-unseen" />
            <span className="mw-ins-stat-name">未开始</span>
            <strong>{summary.unseenCount}</strong>
            <em>张</em>
          </div>
        </div>
      </div>

      {/* Per-Deck Segmented Distribution */}
      <div className="mw-ins-deck-list">
        {decks.map((deck) => {
          const mPct = (deck.masteredCount / Math.max(1, deck.totalCards)) * 100;
          const lPct = (deck.learningCount / Math.max(1, deck.totalCards)) * 100;
          const uPct = Math.max(0, 100 - mPct - lPct);
          return (
            <button
              key={deck.deckPath}
              type="button"
              className="mw-ins-deck-row"
              onClick={() => onOpenDeckReview(deck.deckPath)}
            >
              <div className="mw-ins-deck-row-top">
                <span className="mw-ins-deck-title">
                  <strong>{deck.name}</strong>
                  <em>{deck.group}</em>
                </span>
                <span className="mw-ins-deck-metrics">
                  <span>答对 {deck.accuracyRate}%</span>
                  <span className="mw-ins-metric-strong">
                    {deck.masteredCount}/{deck.totalCards} 张
                  </span>
                  <ArrowUpRight size={13} className="mw-ins-jump-icon" aria-hidden="true" />
                </span>
              </div>
              <div className="mw-ins-segbar" aria-hidden="true">
                <span className="mw-ins-segbar-part is-mastered" style={{ width: `${mPct}%` }} />
                <span className="mw-ins-segbar-part is-learning" style={{ width: `${lPct}%` }} />
                <span className="mw-ins-segbar-part is-new" style={{ width: `${uPct}%` }} />
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
};
