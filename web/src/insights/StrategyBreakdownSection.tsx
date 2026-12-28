import React from "react";
import { ArrowLeftRight, ArrowUpRight, RefreshCw } from "lucide-react";
import type { LearningStrategyKey, StrategyPlan } from "@/practice/strategies";
import type { DataSourceMode } from "@/practice/types";

export interface StrategyBreakdownSectionProps {
  source: DataSourceMode;
  loading: boolean;
  error: string | null;
  plans: readonly StrategyPlan[];
  hasQuestions: boolean;
  onSwitchSource: (next: DataSourceMode) => void;
  onRetry: () => void;
  onStartStrategy: (key: LearningStrategyKey) => void;
  onOpenPractice: () => void;
}

function pct(part: number, total: number): number {
  if (total <= 0) return 0;
  return (part / total) * 100;
}

export const StrategyBreakdownSection: React.FC<StrategyBreakdownSectionProps> = ({
  source,
  loading,
  error,
  plans,
  hasQuestions,
  onSwitchSource,
  onRetry,
  onStartStrategy,
  onOpenPractice,
}) => {
  const isMock = source === "mock";
  const sourceLabel = isMock ? "模拟演练库" : "真实题库";
  const nextSource: DataSourceMode = isMock ? "vault" : "mock";
  const nextSourceLabel = isMock ? "切到真实题库" : "切到模拟演练库";

  return (
    <section
      className="mw-ins-card mw-ins-strategy-section"
      aria-label="练习策略数据"
      data-testid="insights-strategies"
    >
      <header className="mw-ins-card-head">
        <div className="mw-ins-card-title-wrap">
          <div className="mw-ins-title-with-icon">
            <h2>练习策略</h2>
            <span className="mw-ins-badge is-source">{sourceLabel}</span>
          </div>
        </div>

        <button
          type="button"
          className="mw-ins-source-btn"
          onClick={() => onSwitchSource(nextSource)}
          aria-label={`${sourceLabel}，${nextSourceLabel}`}
        >
          <ArrowLeftRight size={12} aria-hidden="true" />
          <span>{nextSourceLabel}</span>
        </button>
      </header>

      {loading && !hasQuestions && plans.length === 0 ? (
        <div className="mw-ins-strategy-state">正在读取练习策略数据…</div>
      ) : error ? (
        <div className="mw-ins-strategy-state is-error" role="alert">
          <span>无法读取练习数据（{error}），请确认工作台服务已启动。</span>
          <button type="button" className="mw-ins-source-btn" onClick={onRetry}>
            <RefreshCw size={12} aria-hidden="true" />
            <span>重试</span>
          </button>
        </div>
      ) : !hasQuestions ? (
        <div className="mw-ins-strategy-state">
          <span>当前题库暂无题目，可前往练习面板录入或切换题库。</span>
          <button type="button" className="mw-ins-action-pill is-card" onClick={onOpenPractice}>
            <span>打开练习</span>
            <ArrowUpRight size={13} aria-hidden="true" />
          </button>
        </div>
      ) : (
        <div className="mw-ins-strategy-grid">
          {plans.map((plan) => {
            const disabled = plan.queue.length === 0;
            const toneClass = plan.key === "fsrs" ? "is-fsrs" : "is-once";

            let headlineValue = "0";
            let headlineLabel = "待练";
            let segs: Array<{ className: string; width: number }> = [];
            let detailItems: string[] = [];

            if (plan.key === "fsrs") {
              headlineValue = String(plan.dueCount + plan.newQueueCount);
              headlineLabel = "今日待练";
              const total = Math.max(1, plan.poolCount);
              segs = [
                { className: "is-due", width: pct(plan.dueCount, total) },
                { className: "is-new-item", width: pct(plan.newCount, total) },
                { className: "is-scheduled", width: pct(plan.scheduledCount, total) },
              ];
              detailItems = [
                `共 ${plan.poolCount} 题`,
                `到期 ${plan.dueCount}`,
                `新卡 ${plan.newCount}`,
                `已排期 ${plan.scheduledCount}`,
              ];
              if (plan.mistakeEnqueuedCount > 0) {
                detailItems.push(`错题加入 ${plan.mistakeEnqueuedCount}`);
              }
              if (plan.accuracyRate !== null) {
                detailItems.push(`答对率 ${plan.accuracyRate}%`);
              }
            } else {
              headlineValue = String(plan.pendingCount);
              headlineLabel = "待练";
              const total = Math.max(1, plan.poolCount);
              segs = [
                { className: "is-accepted-ok", width: pct(plan.acceptedCorrectCount, total) },
                { className: "is-accepted-other", width: pct(plan.acceptedOtherCount, total) },
                { className: "is-new", width: pct(plan.pendingCount, total) },
              ];
              detailItems = [`共 ${plan.poolCount} 题`, `已接受 ${plan.acceptedCount}`];
              if (plan.acceptedCount > 0) {
                detailItems.push(
                  `答对 ${plan.acceptedCorrectCount} · 其余 ${plan.acceptedOtherCount}`,
                );
              }
              if (plan.accuracyRate !== null) {
                detailItems.push(`答对率 ${plan.accuracyRate}%`);
              }
            }

            return (
              <article
                key={plan.key}
                className={`mw-ins-strategy-card ${toneClass}`}
                data-testid={`insights-strategy-${plan.key}`}
              >
                <div className="mw-ins-strategy-head">
                  <div className="mw-ins-strategy-title">
                    <h3>{plan.title}</h3>
                    <span className={`mw-ins-mini-tag ${toneClass}`}>{plan.tag}</span>
                  </div>
                  <button
                    type="button"
                    className={`mw-ins-action-pill ${toneClass}`}
                    disabled={disabled}
                    onClick={() => onStartStrategy(plan.key)}
                  >
                    <span>{plan.actionLabel}</span>
                    <ArrowUpRight size={13} aria-hidden="true" />
                  </button>
                </div>

                <div className="mw-ins-strategy-kpi">
                  <strong>{headlineValue}</strong>
                  <span>题 · {headlineLabel}</span>
                </div>

                <div className="mw-ins-segbar" aria-hidden="true">
                  {segs.map((seg, idx) =>
                    seg.width > 0 ? (
                      <span
                        key={idx}
                        className={`mw-ins-segbar-part ${seg.className}`}
                        style={{ width: `${seg.width}%` }}
                      />
                    ) : null,
                  )}
                </div>

                <div className="mw-ins-strategy-meta">
                  {detailItems.map((item) => (
                    <span key={item}>{item}</span>
                  ))}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
};
