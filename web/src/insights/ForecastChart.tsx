import React, { useMemo, useState } from "react";
import { CalendarDays } from "lucide-react";
import type { ReviewForecastDay } from "./types";

export interface ForecastChartProps {
  days: readonly ReviewForecastDay[];
  forecast14dTotals: { cardsDue: number; englishDue: number };
}

const CHART_W = 480;
const CHART_H = 156;
const PAD_TOP = 22;
const PAD_BOTTOM = 34;
const PAD_LEFT = 8;
const PAD_RIGHT = 8;

export const ForecastChart: React.FC<ForecastChartProps> = ({ days, forecast14dTotals }) => {
  const [activeIdx, setActiveIdx] = useState<number | null>(null);

  const maxVal = useMemo(() => {
    const peak = Math.max(10, ...days.flatMap((d) => [d.cardsDue, d.englishDue]));
    return Math.ceil((peak * 1.15) / 10) * 10;
  }, [days]);

  const cardsPeak = useMemo(
    () => days.reduce((best, cur) => (cur.cardsDue > best.cardsDue ? cur : best), days[0]),
    [days],
  );
  const englishPeak = useMemo(
    () => days.reduce((best, cur) => (cur.englishDue > best.englishDue ? cur : best), days[0]),
    [days],
  );

  const cardsWeek = useMemo(() => days.reduce((s, d) => s + d.cardsDue, 0), [days]);
  const englishWeek = useMemo(() => days.reduce((s, d) => s + d.englishDue, 0), [days]);

  const plotH = CHART_H - PAD_TOP - PAD_BOTTOM;
  const plotW = CHART_W - PAD_LEFT - PAD_RIGHT;
  const colStep = plotW / Math.max(1, days.length);
  const barW = Math.min(14, colStep * 0.25);
  const pairGap = 4;
  const baseY = PAD_TOP + plotH;
  const midY = PAD_TOP + plotH / 2;

  const inspected = activeIdx !== null ? days[activeIdx] : null;

  return (
    <section
      className="mw-ins-card mw-ins-chart-card"
      aria-label="未来 7 天"
      data-testid="insights-forecast"
    >
      <header className="mw-ins-stat-top">
        <div className="mw-ins-title-with-icon">
          <CalendarDays size={16} strokeWidth={1.6} className="mw-ins-icon" aria-hidden="true" />
          <h2>未来 7 天</h2>
        </div>

        <div className="mw-ins-legend" aria-hidden="true">
          <span className="mw-ins-legend-dot is-card">卡片</span>
          <span className="mw-ins-legend-dot is-english">英语</span>
          <span className="mw-ins-legend-dot is-overdue">逾期</span>
        </div>
      </header>

      <div className="mw-ins-svg-wrap" onMouseLeave={() => setActiveIdx(null)}>
        <svg
          className="mw-ins-svg"
          viewBox={`0 0 ${CHART_W} ${CHART_H}`}
          role="img"
          aria-label="未来 7 天到期柱状图"
        >
          <line
            x1={PAD_LEFT}
            x2={CHART_W - PAD_RIGHT}
            y1={midY}
            y2={midY}
            className="mw-ins-guide-line"
          />
          <line
            x1={PAD_LEFT}
            x2={CHART_W - PAD_RIGHT}
            y1={baseY}
            y2={baseY}
            className="mw-ins-axis-line"
          />

          {days.map((day, idx) => {
            const cx = PAD_LEFT + colStep * idx + colStep / 2;
            const leftX = cx - pairGap / 2 - barW;
            const rightX = cx + pairGap / 2;

            const cardTotalH = (day.cardsDue / Math.max(1, maxVal)) * plotH;
            const cardOverdueH =
              day.cardsOverdue > 0
                ? Math.min(cardTotalH, (day.cardsOverdue / Math.max(1, maxVal)) * plotH)
                : 0;
            const cardFreshH = Math.max(0, cardTotalH - cardOverdueH);
            const cardTopY = baseY - cardTotalH;

            const engTotalH = (day.englishDue / Math.max(1, maxVal)) * plotH;
            const engOverdueH =
              day.englishOverdue > 0
                ? Math.min(engTotalH, (day.englishOverdue / Math.max(1, maxVal)) * plotH)
                : 0;
            const engFreshH = Math.max(0, engTotalH - engOverdueH);
            const engTopY = baseY - engTotalH;

            const isCardPeak = day.date === cardsPeak.date && day.cardsDue > 0;
            const isEngPeak = day.date === englishPeak.date && day.englishDue > 0;
            const isActive = activeIdx === idx;
            const dimmed = activeIdx !== null && !isActive;
            const emphasizeCard = isActive || (activeIdx === null && isCardPeak);
            const emphasizeEng = isActive || (activeIdx === null && isEngPeak);

            return (
              <g
                key={day.date}
                tabIndex={0}
                aria-label={`${day.label} ${day.shortDate}：卡片 ${day.cardsDue}，英语 ${day.englishDue}`}
                style={{ "--bar-i": idx } as React.CSSProperties}
                className={`mw-ins-bar-col ${isActive ? "is-active" : ""} ${
                  dimmed ? "is-dimmed" : ""
                }`}
                onMouseEnter={() => setActiveIdx(idx)}
                onFocus={() => setActiveIdx(idx)}
                onBlur={() => setActiveIdx((cur) => (cur === idx ? null : cur))}
                onClick={() => setActiveIdx((cur) => (cur === idx ? null : idx))}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setActiveIdx((cur) => (cur === idx ? null : idx));
                  } else if (e.key === "Escape") {
                    setActiveIdx(null);
                  }
                }}
              >
                <rect
                  x={PAD_LEFT + colStep * idx}
                  y={PAD_TOP - 8}
                  width={colStep}
                  height={plotH + PAD_BOTTOM + 8}
                  rx={6}
                  className="mw-ins-bar-hit"
                />

                {cardFreshH > 0 ? (
                  <rect
                    x={leftX}
                    y={cardTopY}
                    width={barW}
                    height={Math.max(3, cardFreshH - (cardOverdueH > 0 ? 1.5 : 0))}
                    rx={2}
                    className={`mw-ins-bar-card ${emphasizeCard ? "is-focus" : ""}`}
                  />
                ) : null}
                {cardOverdueH > 0 ? (
                  <rect
                    x={leftX}
                    y={baseY - cardOverdueH}
                    width={barW}
                    height={Math.max(3, cardOverdueH)}
                    rx={2}
                    className="mw-ins-bar-overdue"
                  />
                ) : null}

                {engFreshH > 0 ? (
                  <rect
                    x={rightX}
                    y={engTopY}
                    width={barW}
                    height={Math.max(3, engFreshH - (engOverdueH > 0 ? 1.5 : 0))}
                    rx={2}
                    className={`mw-ins-bar-english ${emphasizeEng ? "is-focus" : ""}`}
                  />
                ) : null}
                {engOverdueH > 0 ? (
                  <rect
                    x={rightX}
                    y={baseY - engOverdueH}
                    width={barW}
                    height={Math.max(3, engOverdueH)}
                    rx={2}
                    className="mw-ins-bar-overdue"
                  />
                ) : null}

                <text
                  x={leftX + barW / 2}
                  y={Math.max(12, cardTopY - 6)}
                  textAnchor="middle"
                  className={`mw-ins-bar-value ${emphasizeCard ? "is-card-peak" : ""}`}
                >
                  {day.cardsDue}
                </text>
                <text
                  x={rightX + barW / 2}
                  y={Math.max(12, engTopY - 6)}
                  textAnchor="middle"
                  className={`mw-ins-bar-value ${emphasizeEng ? "is-english-peak" : ""}`}
                >
                  {day.englishDue}
                </text>

                <text
                  x={cx}
                  y={baseY + 15}
                  textAnchor="middle"
                  className={`mw-ins-axis-label ${idx === 0 ? "is-today" : ""}`}
                >
                  {day.label}
                </text>
                <text x={cx} y={baseY + 29} textAnchor="middle" className="mw-ins-axis-sublabel">
                  {day.shortDate}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      <footer className="mw-ins-card-foot">
        {inspected ? (
          <div className="mw-ins-readout">
            <strong className="mw-ins-readout-date">
              {inspected.label} {inspected.shortDate}
            </strong>
            <span className="mw-ins-legend-dot is-card">
              卡片 <strong>{inspected.cardsDue}</strong>
              {inspected.cardsOverdue > 0 ? (
                <span className="mw-ins-pill is-wait">逾期 {inspected.cardsOverdue}</span>
              ) : null}
            </span>
            <span className="mw-ins-legend-dot is-english">
              英语 <strong>{inspected.englishDue}</strong>
              {inspected.englishOverdue > 0 ? (
                <span className="mw-ins-pill is-wait">逾期 {inspected.englishOverdue}</span>
              ) : null}
            </span>
          </div>
        ) : (
          <div className="mw-ins-readout is-spread">
            <span className="mw-ins-readout-group">
              <span className="mw-ins-readout-period">7 天</span>
              <span className="mw-ins-legend-dot is-card">
                <strong>{cardsWeek}</strong>
              </span>
              <span className="mw-ins-legend-dot is-english">
                <strong>{englishWeek}</strong>
              </span>
            </span>
            <span className="mw-ins-readout-group">
              <span className="mw-ins-readout-period">14 天</span>
              <span className="mw-ins-legend-dot is-card">
                <strong>{forecast14dTotals.cardsDue}</strong>
              </span>
              <span className="mw-ins-legend-dot is-english">
                <strong>{forecast14dTotals.englishDue}</strong>
              </span>
            </span>
          </div>
        )}
      </footer>
    </section>
  );
};
