import React from "react";
import { CheckCircle2, Layers, RefreshCw } from "lucide-react";
import type { StrategyPlan } from "@/practice/strategies";

export interface StrategyBreakdownSectionProps {
  loading: boolean;
  error: string | null;
  plans: readonly StrategyPlan[];
  hasQuestions: boolean;
  onRetry: () => void;
}

interface BarSegment {
  className: string;
  width: number;
}

interface DetailItem {
  key: string;
  text: string;
  tone?: "alert";
}

function pct(part: number, total: number): number {
  if (total <= 0) return 0;
  return (part / total) * 100;
}

export const StrategyBreakdownSection: React.FC<StrategyBreakdownSectionProps> = ({
  loading,
  error,
  plans,
  hasQuestions,
  onRetry,
}) => {
  if (loading && !hasQuestions && plans.length === 0) {
    return (
      <section
        className="mw-ins-card mw-ins-state-card"
        aria-label="练习策略"
        data-testid="insights-strategies"
      >
        <span>正在加载练习策略…</span>
      </section>
    );
  }

  if (error) {
    return (
      <section
        className="mw-ins-card mw-ins-state-card is-error"
        aria-label="练习策略"
        data-testid="insights-strategies"
        role="alert"
      >
        <span>无法加载练习策略：{error}</span>
        <button
          type="button"
          className="mw-ins-retry-btn"
          aria-disabled={loading || undefined}
          aria-busy={loading || undefined}
          onClick={() => {
            if (!loading) onRetry();
          }}
        >
          <RefreshCw size={14} strokeWidth={1.6} aria-hidden="true" />
          <span>重试</span>
        </button>
      </section>
    );
  }

  if (!hasQuestions) {
    return (
      <section
        className="mw-ins-card mw-ins-state-card"
        aria-label="练习策略"
        data-testid="insights-strategies"
      >
        <span>暂无题目</span>
      </section>
    );
  }

  return (
    <section
      className="mw-ins-strategy-grid"
      aria-label="练习策略"
      data-testid="insights-strategies"
    >
      {plans.map((plan) => {
        const isFsrs = plan.key === "fsrs";
        const total = Math.max(1, plan.poolCount);

        let headlineValue = "0";
        let segs: BarSegment[] = [];
        let detailItems: DetailItem[] = [];
        let statusNode: React.ReactNode = null;

        if (isFsrs) {
          headlineValue = String(plan.dueCount + plan.newQueueCount);
          segs = [
            { className: "is-bad", width: pct(plan.dueCount, total) },
            { className: "is-wait", width: pct(plan.newCount, total) },
            { className: "is-muted", width: pct(plan.scheduledCount, total) },
          ];
          detailItems = [
            {
              key: "due",
              text: `到期 ${plan.dueCount}`,
              tone: plan.dueCount > 0 ? "alert" : undefined,
            },
            { key: "new", text: `新卡 ${plan.newCount}` },
          ];
          if (plan.scheduledCount > 0) {
            detailItems.push({ key: "scheduled", text: `已排期 ${plan.scheduledCount}` });
          }
          detailItems.push({ key: "total", text: `共 ${plan.poolCount}` });

          if (plan.dueCount > 0) {
            statusNode = <span className="mw-ins-pill is-bad">待复习</span>;
          } else if (plan.newQueueCount > 0) {
            statusNode = <span className="mw-ins-pill is-wait">有新卡</span>;
          } else if (plan.poolCount > 0) {
            statusNode = <span className="mw-ins-pill is-ok">已清零</span>;
          }
        } else {
          headlineValue = String(plan.pendingCount);
          segs = [
            { className: "is-ok", width: pct(plan.acceptedCorrectCount, total) },
            { className: "is-wait", width: pct(plan.acceptedOtherCount, total) },
          ];
          detailItems = [
            { key: "accepted", text: `已接受 ${plan.acceptedCount}` },
            { key: "total", text: `共 ${plan.poolCount}` },
          ];

          if (plan.poolCount > 0 && plan.pendingCount === 0) {
            statusNode = <span className="mw-ins-pill is-ok">已完成</span>;
          } else if (plan.poolCount > 0 && plan.acceptedCount > 0) {
            const acceptedPct = Math.round((plan.acceptedCount / plan.poolCount) * 100);
            statusNode = <span className="mw-ins-chip">{acceptedPct}%</span>;
          } else if (plan.poolCount > 0) {
            statusNode = <span className="mw-ins-chip">未开始</span>;
          }
        }

        const visibleSegs = segs.filter((seg) => seg.width > 0);

        return (
          <article
            key={plan.key}
            className="mw-ins-card mw-ins-stat-card"
            data-testid={`insights-strategy-${plan.key}`}
          >
            <div className="mw-ins-stat-top">
              <div className="mw-ins-title-with-icon">
                {isFsrs ? (
                  <Layers
                    size={16}
                    strokeWidth={1.6}
                    className="mw-ins-icon is-brand"
                    aria-hidden="true"
                  />
                ) : (
                  <CheckCircle2
                    size={16}
                    strokeWidth={1.6}
                    className="mw-ins-icon is-english"
                    aria-hidden="true"
                  />
                )}
                <h2>{plan.title}</h2>
              </div>
              {statusNode}
            </div>

            <div className="mw-ins-stat-kpi">
              <strong className="mw-ins-stat-num">{headlineValue}</strong>
              <span className="mw-ins-stat-unit">待练</span>
            </div>

            <div className="mw-ins-stat-meta">
              {detailItems.map((item) => (
                <span key={item.key} className={item.tone === "alert" ? "is-alert" : undefined}>
                  {item.text}
                </span>
              ))}
            </div>

            <div className="mw-ins-stat-chart">
              <div className="mw-ins-bar is-lg" aria-hidden="true">
                {visibleSegs.map((seg, idx) => (
                  <span
                    key={seg.className}
                    className={`mw-ins-bar-fill ${seg.className} ${idx === 0 ? "is-lead" : ""}`}
                    style={{ width: `${seg.width}%` }}
                  />
                ))}
              </div>
            </div>
          </article>
        );
      })}
    </section>
  );
};
