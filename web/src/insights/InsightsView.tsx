import React, { useMemo, useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { createDemoInsightsSnapshot } from "./demoInsightsData";
import { DeckMasteryCard } from "./DeckMasteryCard";
import { EnglishRadarCard } from "./EnglishRadarCard";
import { ForecastChart } from "./ForecastChart";
import { MistakeBreakdownCard } from "./MistakeBreakdownCard";
import type { InsightsSnapshot, StudySubjectTab } from "./types";
import "./insights.css";

export interface InsightsViewProps {
  snapshot?: InsightsSnapshot;
  onOpenDeckReview: (deckPath?: string) => void;
  onOpenEnglish: (skillKey?: string) => void;
}

export const InsightsView: React.FC<InsightsViewProps> = ({
  snapshot: providedSnapshot,
  onOpenDeckReview,
  onOpenEnglish,
}) => {
  const snapshot = useMemo(
    () => providedSnapshot ?? createDemoInsightsSnapshot(),
    [providedSnapshot],
  );
  const [forecastSubject, setForecastSubject] = useState<StudySubjectTab>("cards");

  return (
    <div className="mw-insights-container" data-testid="insights-view">
      <div className="mw-insights">
        <div className="mw-insights-inner">
          {/* Header */}
          <header className="mw-ins-header">
            <div className="mw-ins-title-block">
              <div className="mw-ins-eyebrow">
                <span>知识卡片 · 英语词库</span>
                <span className="mw-ins-badge is-demo">模拟数据</span>
              </div>
              <h1>学习概览</h1>
            </div>
          </header>

          {/* Row 1: Mastery Snapshot (Knowledge Cards Donut + English 5-Skill Radar) */}
          <div className="mw-ins-bento-2">
            <DeckMasteryCard
              summary={snapshot.cardsSummary}
              decks={snapshot.deckProgress}
              onOpenDeckReview={onOpenDeckReview}
            />
            <EnglishRadarCard progress={snapshot.englishProgress} onOpenEnglish={onOpenEnglish} />
          </div>

          {/* Row 2: Forward Expectation (7-Day Forecast) + Mistake Cause Breakdown */}
          <div className="mw-ins-bento-weighted">
            <ForecastChart
              days={snapshot.forecast7d}
              forecast14dTotals={snapshot.forecast14dTotals}
              subject={forecastSubject}
              onSubjectChange={setForecastSubject}
            />
            <MistakeBreakdownCard
              englishCauses={snapshot.englishMistakeCauses}
              cardByDeck={snapshot.cardMistakeByDeck}
              onOpenDeckReview={onOpenDeckReview}
              onOpenEnglish={onOpenEnglish}
            />
          </div>

          {/* Row 3: Side-by-Side Actionable Mistakes (Forgotten Cards + Weak Words) */}
          <div className="mw-ins-bento-2" data-testid="insights-mistakes-row">
            <section className="mw-ins-card" aria-label="总忘的知识卡">
              <header className="mw-ins-card-head">
                <div className="mw-ins-card-title-wrap">
                  <h2>总忘的知识卡</h2>
                  <span className="mw-ins-card-sub">按历史遗忘次数排序，点选直接重刷</span>
                </div>
              </header>

              <div className="mw-ins-focus-list">
                {snapshot.mistakeCards.map((card) => (
                  <button
                    key={card.id}
                    type="button"
                    className="mw-ins-focus-row"
                    onClick={() => onOpenDeckReview(card.deckPath)}
                  >
                    <div className="mw-ins-focus-main">
                      <div className="mw-ins-focus-title">{card.question}</div>
                      <div className="mw-ins-focus-meta">
                        <span className="mw-ins-mini-tag is-card">{card.deckName}</span>
                      </div>
                    </div>
                    <div className="mw-ins-focus-right">
                      <span
                        className={`mw-ins-score-pill ${
                          card.forgotCount >= 4 ? "is-danger" : "is-warn"
                        }`}
                      >
                        忘了 {card.forgotCount} 次
                      </span>
                      <ArrowUpRight size={14} className="mw-ins-jump-icon" aria-hidden="true" />
                    </div>
                  </button>
                ))}
              </div>
            </section>

            <section className="mw-ins-card" aria-label="总错的英语词">
              <header className="mw-ins-card-head">
                <div className="mw-ins-card-title-wrap">
                  <h2>总错的英语词</h2>
                  <span className="mw-ins-card-sub">按累计错题次数排序，标出最弱环节</span>
                </div>
              </header>

              <div className="mw-ins-focus-list">
                {snapshot.mistakeWords.map((word) => (
                  <button
                    key={word.id}
                    type="button"
                    className="mw-ins-focus-row"
                    onClick={() => onOpenEnglish(word.weakSkill)}
                  >
                    <div className="mw-ins-focus-main">
                      <div className="mw-ins-focus-word-line">
                        <strong className="mw-ins-word-text">{word.text}</strong>
                        <span className="mw-ins-word-meaning">{word.meaningZh}</span>
                      </div>
                      <div className="mw-ins-focus-meta">
                        <span className="mw-ins-mini-tag is-english">
                          {word.weakSkillLabel}常错
                        </span>
                        <span>正确率 {word.accuracyRate}%</span>
                      </div>
                    </div>
                    <div className="mw-ins-focus-right">
                      <span
                        className={`mw-ins-score-pill ${
                          word.mistakeCount >= 6 ? "is-danger" : "is-warn"
                        }`}
                      >
                        错 {word.mistakeCount} 次
                      </span>
                      <ArrowUpRight size={14} className="mw-ins-jump-icon" aria-hidden="true" />
                    </div>
                  </button>
                ))}
              </div>
            </section>
          </div>
        </div>
      </div>
    </div>
  );
};
