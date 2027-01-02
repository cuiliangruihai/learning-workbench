import React from "react";
import { CircleAlert } from "lucide-react";
import type { MistakeCauseItem } from "./types";

export interface MistakeBreakdownCardProps {
  englishCauses: readonly MistakeCauseItem[];
  cardByDeck: readonly MistakeCauseItem[];
}

interface CauseColumnProps {
  title: string;
  total: number;
  items: readonly MistakeCauseItem[];
  tone: "english" | "card";
}

const CauseColumn: React.FC<CauseColumnProps> = ({ title, total, items, tone }) => {
  const maxShare = Math.max(1, ...items.map((item) => item.sharePercent));

  return (
    <div className="mw-ins-cause-col">
      <div className="mw-ins-cause-col-head">
        <h3>{title}</h3>
        <span className="mw-ins-count">{total}</span>
      </div>

      <div className="mw-ins-cause-list">
        {items.map((item, idx) => {
          const isTop = idx === 0;
          const fillClass = isTop ? (tone === "card" ? "is-brand" : "is-wait") : "is-muted";

          return (
            <div
              key={item.id}
              style={{ "--row-i": idx } as React.CSSProperties}
              className="mw-ins-progress-row"
            >
              <div className="mw-ins-progress-row-top">
                <span className={`mw-ins-row-name ${isTop ? "is-top" : ""}`}>{item.label}</span>
                <span className="mw-ins-row-metric">
                  <strong>{item.count}</strong>
                  <span className="mw-ins-row-share">{item.sharePercent}%</span>
                </span>
              </div>
              <div className="mw-ins-bar" aria-hidden="true">
                <span
                  className={`mw-ins-bar-fill ${fillClass} is-lead`}
                  style={{ width: `${(item.sharePercent / maxShare) * 100}%` }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};

export const MistakeBreakdownCard: React.FC<MistakeBreakdownCardProps> = ({
  englishCauses,
  cardByDeck,
}) => {
  const englishTotal = englishCauses.reduce((sum, item) => sum + item.count, 0);
  const cardTotal = cardByDeck.reduce((sum, item) => sum + item.count, 0);

  return (
    <section
      className="mw-ins-card mw-ins-cause-card"
      aria-label="错因"
      data-testid="insights-mistake-causes"
    >
      <header className="mw-ins-stat-top">
        <div className="mw-ins-title-with-icon">
          <CircleAlert size={16} strokeWidth={1.6} className="mw-ins-icon" aria-hidden="true" />
          <h2>错因</h2>
        </div>
      </header>

      <div className="mw-ins-cause-columns">
        <CauseColumn title="英语" total={englishTotal} items={englishCauses} tone="english" />
        <CauseColumn title="卡片" total={cardTotal} items={cardByDeck} tone="card" />
      </div>
    </section>
  );
};
