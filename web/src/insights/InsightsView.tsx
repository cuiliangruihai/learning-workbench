import React, { useEffect, useMemo, useRef, useState } from "react";
import { useSlidingIndicator } from "@/design-system";
import { buildStrategyPlans } from "@/practice/strategies";
import type { BootstrapPayload, DataSourceMode } from "@/practice/types";
import { createDemoInsightsSnapshot } from "./demoInsightsData";
import { DeckMasteryCard } from "./DeckMasteryCard";
import { EnglishRadarCard } from "./EnglishRadarCard";
import { ForecastChart } from "./ForecastChart";
import { fetchLiveInsights, fetchLiveSignals } from "./insightsApi";
import { MistakeBreakdownCard } from "./MistakeBreakdownCard";
import { SignalWeaknessSection } from "./SignalWeaknessSection";
import { StrategyBreakdownSection } from "./StrategyBreakdownSection";
import type { InsightsSnapshot, SignalDiagnosticsSnapshot } from "./types";
import "./insights.css";

export interface InsightsPracticeInput {
  source: DataSourceMode;
  data: BootstrapPayload | null;
  loading: boolean;
  error: string | null;
  onSwitchSource: (next: DataSourceMode) => void;
  onRetry: () => void;
}

export interface InsightsViewProps {
  snapshot?: InsightsSnapshot;
  signals?: SignalDiagnosticsSnapshot | null;
  practice?: InsightsPracticeInput;
}

export const InsightsView: React.FC<InsightsViewProps> = ({
  snapshot: providedSnapshot,
  signals: providedSignals,
  practice,
}) => {
  const [liveSnapshot, setLiveSnapshot] = useState<InsightsSnapshot | null>(null);
  const [liveSignals, setLiveSignals] = useState<SignalDiagnosticsSnapshot | null>(null);
  const fallbackDemoSnapshot = useMemo(() => createDemoInsightsSnapshot(), []);

  const activeSource: DataSourceMode = practice?.source ?? "mock";
  const practiceUpdatedAt = practice?.data?.state.updatedAt ?? "";

  useEffect(() => {
    if (providedSnapshot !== undefined && providedSignals !== undefined) return;
    const controller = new AbortController();
    let cancelled = false;

    if (providedSnapshot === undefined) {
      void fetchLiveInsights(activeSource, controller.signal).then((result) => {
        if (!cancelled) setLiveSnapshot(result);
      });
    }
    if (providedSignals === undefined) {
      void fetchLiveSignals(activeSource, controller.signal).then((result) => {
        if (!cancelled) setLiveSignals(result);
      });
    }

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [activeSource, practiceUpdatedAt, providedSignals, providedSnapshot]);

  const snapshot = providedSnapshot ?? liveSnapshot ?? fallbackDemoSnapshot;
  const activeSignals = providedSignals !== undefined ? providedSignals : liveSignals;

  const strategyPlans = useMemo(
    () => (practice?.data ? buildStrategyPlans(practice.data.questions, practice.data.state) : []),
    [practice?.data],
  );

  const sourceSwitchRef = useRef<HTMLDivElement | null>(null);
  const sourceGlider = useSlidingIndicator(sourceSwitchRef, practice?.source ?? null, {
    selector: ".mw-ins-source-btn[aria-pressed='true']",
  });

  return (
    <div className="mw-insights-container" data-testid="insights-view">
      <div className="mw-insights">
        <div className="mw-insights-inner">
          <header className="mw-ins-header">
            <h1>学习概览</h1>

            {practice ? (
              <div
                ref={sourceSwitchRef}
                className={`mw-ins-source-switch wb-sliding-track ${
                  sourceGlider.visible ? "has-glider" : ""
                }`}
                role="group"
                aria-label="题库数据源"
              >
                {sourceGlider.visible ? (
                  <span
                    className={`mw-ins-source-glider wb-sliding-pill ${
                      sourceGlider.animated ? "is-animated" : ""
                    }`}
                    style={sourceGlider.style}
                    aria-hidden="true"
                  />
                ) : null}
                <button
                  type="button"
                  className={`mw-ins-source-btn ${practice.source === "vault" ? "is-active" : ""}`}
                  aria-pressed={practice.source === "vault"}
                  onClick={() => {
                    if (practice.source !== "vault") practice.onSwitchSource("vault");
                  }}
                >
                  真实题库
                </button>
                <button
                  type="button"
                  className={`mw-ins-source-btn ${practice.source === "mock" ? "is-active" : ""}`}
                  aria-pressed={practice.source === "mock"}
                  onClick={() => {
                    if (practice.source !== "mock") practice.onSwitchSource("mock");
                  }}
                >
                  模拟演练库
                </button>
              </div>
            ) : null}
          </header>

          {practice ? (
            <StrategyBreakdownSection
              loading={practice.loading}
              error={practice.error}
              plans={strategyPlans}
              hasQuestions={Boolean(practice.data?.questions.length)}
              onRetry={practice.onRetry}
            />
          ) : null}

          <div className="mw-ins-grid-2">
            <DeckMasteryCard summary={snapshot.cardsSummary} decks={snapshot.deckProgress} />
            <EnglishRadarCard progress={snapshot.englishProgress} />
          </div>

          <div className="mw-ins-grid-2">
            <ForecastChart
              days={snapshot.forecast7d}
              forecast14dTotals={snapshot.forecast14dTotals}
            />
            <MistakeBreakdownCard
              englishCauses={snapshot.englishMistakeCauses}
              cardByDeck={snapshot.cardMistakeByDeck}
            />
          </div>

          {activeSignals ? <SignalWeaknessSection signals={activeSignals} /> : null}
        </div>
      </div>
    </div>
  );
};
