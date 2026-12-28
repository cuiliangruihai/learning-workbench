import React, { useMemo, useState } from "react";
import { buildStrategyPlans, type LearningStrategyKey } from "@/practice/strategies";
import type { BootstrapPayload, DataSourceMode } from "@/practice/types";
import { createDemoInsightsSnapshot } from "./demoInsightsData";
import { DeckMasteryCard } from "./DeckMasteryCard";
import { EnglishRadarCard } from "./EnglishRadarCard";
import { ForecastChart } from "./ForecastChart";
import { MistakeBreakdownCard } from "./MistakeBreakdownCard";
import { StrategyBreakdownSection } from "./StrategyBreakdownSection";
import type { InsightsSnapshot, StudySubjectTab } from "./types";
import "./insights.css";

export interface InsightsPracticeInput {
  source: DataSourceMode;
  data: BootstrapPayload | null;
  loading: boolean;
  error: string | null;
  onSwitchSource: (next: DataSourceMode) => void;
  onRetry: () => void;
  onStartStrategy: (key: LearningStrategyKey) => void;
  onOpenPractice: () => void;
}

export interface InsightsViewProps {
  snapshot?: InsightsSnapshot;
  practice?: InsightsPracticeInput;
  onOpenDeckReview: (deckPath?: string) => void;
  onOpenEnglish: (skillKey?: string) => void;
}

export const InsightsView: React.FC<InsightsViewProps> = ({
  snapshot: providedSnapshot,
  practice,
  onOpenDeckReview,
  onOpenEnglish,
}) => {
  const snapshot = useMemo(
    () => providedSnapshot ?? createDemoInsightsSnapshot(),
    [providedSnapshot],
  );
  const strategyPlans = useMemo(
    () => (practice?.data ? buildStrategyPlans(practice.data.questions, practice.data.state) : []),
    [practice?.data],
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
                <span className="mw-ins-badge is-demo">卡片与英语为模拟数据</span>
              </div>
              <h1>学习概览</h1>
            </div>
          </header>

          {practice ? (
            <StrategyBreakdownSection
              source={practice.source}
              loading={practice.loading}
              error={practice.error}
              plans={strategyPlans}
              hasQuestions={Boolean(practice.data?.questions.length)}
              onSwitchSource={practice.onSwitchSource}
              onRetry={practice.onRetry}
              onStartStrategy={practice.onStartStrategy}
              onOpenPractice={practice.onOpenPractice}
            />
          ) : null}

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
        </div>
      </div>
    </div>
  );
};
