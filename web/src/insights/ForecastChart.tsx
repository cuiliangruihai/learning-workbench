import React, { useMemo, useRef, useState } from "react";
import { useSlidingIndicator } from "@/design-system";
import type { ReviewForecastDay, StudySubjectTab } from "./types";

export interface ForecastChartProps {
  days: readonly ReviewForecastDay[];
  forecast14dTotals: { cardsDue: number; englishDue: number };
  subject: StudySubjectTab;
  onSubjectChange: (next: StudySubjectTab) => void;
}

const CHART_W = 480;
const CHART_H = 192;
const PAD_TOP = 26;
const PAD_BOTTOM = 36;
const PAD_LEFT = 14;
const PAD_RIGHT = 14;

const SUBJECT_OPTIONS: Array<{ key: StudySubjectTab; label: string }> = [
  { key: "cards", label: "知识卡" },
  { key: "english", label: "英语" },
];

export const ForecastChart: React.FC<ForecastChartProps> = ({
  days,
  forecast14dTotals,
  subject,
  onSubjectChange,
}) => {
  const [activeIdx, setActiveIdx] = useState<number | null>(null);
  const segRef = useRef<HTMLDivElement | null>(null);
  const segGlider = useSlidingIndicator(segRef, subject, {
    selector: ".mw-ins-seg-btn.is-active",
  });

  const unit = subject === "cards" ? "张" : "题";

  const bars = useMemo(
    () =>
      days.map((d) => ({
        day: d,
        value: subject === "cards" ? d.cardsDue : d.englishDue,
        overdue: subject === "cards" ? d.cardsOverdue : d.englishOverdue,
      })),
    [days, subject],
  );

  const maxVal = useMemo(() => {
    const peak = Math.max(10, ...bars.map((b) => b.value));
    return Math.ceil((peak * 1.18) / 10) * 10;
  }, [bars]);

  const peakBar = useMemo(
    () => bars.reduce((best, cur) => (cur.value > best.value ? cur : best), bars[0]),
    [bars],
  );

  const sumWeek = useMemo(() => bars.reduce((s, b) => s + b.value, 0), [bars]);
  const total14d = subject === "cards" ? forecast14dTotals.cardsDue : forecast14dTotals.englishDue;

  const plotH = CHART_H - PAD_TOP - PAD_BOTTOM;
  const plotW = CHART_W - PAD_LEFT - PAD_RIGHT;
  const colStep = plotW / Math.max(1, bars.length);
  const barW = Math.min(36, colStep * 0.56);
  const baseY = PAD_TOP + plotH;

  const inspected = activeIdx !== null ? bars[activeIdx] : null;

  return (
    <section
      className="mw-ins-card mw-ins-chart-card"
      aria-label="未来 7 天到期预期"
      data-testid="insights-forecast"
    >
      <header className="mw-ins-card-head">
        <div className="mw-ins-card-title-wrap">
          <h2>未来 7 天到期预期</h2>
          <span className="mw-ins-card-sub">
            本周共到期 <strong>{sumWeek}</strong> {unit} ·{" "}
            <strong className="is-warn-ink">{peakBar.day.label}</strong>峰值（{peakBar.value} {unit}
            ）
          </span>
        </div>

        <div
          ref={segRef}
          className={`mw-ins-segmented wb-sliding-track ${segGlider.visible ? "has-glider" : ""}`}
          role="tablist"
          aria-label="未来到期切换"
        >
          {segGlider.visible && (
            <span
              className={`mw-ins-seg-glider wb-sliding-pill ${segGlider.animated ? "is-animated" : ""}`}
              style={segGlider.style}
              aria-hidden="true"
            />
          )}
          {SUBJECT_OPTIONS.map((opt) => (
            <button
              key={opt.key}
              type="button"
              role="tab"
              aria-selected={subject === opt.key}
              className={`mw-ins-seg-btn ${subject === opt.key ? "is-active" : ""} is-tone-${opt.key}`}
              onClick={() => onSubjectChange(opt.key)}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </header>

      <div className="mw-ins-svg-wrap" onMouseLeave={() => setActiveIdx(null)}>
        <svg
          className="mw-ins-svg"
          viewBox={`0 0 ${CHART_W} ${CHART_H}`}
          role="img"
          aria-label="未来七天每日到期复习量柱状图"
        >
          <line
            x1={PAD_LEFT}
            x2={CHART_W - PAD_RIGHT}
            y1={baseY}
            y2={baseY}
            className="mw-ins-axis-line"
          />

          {bars.map((bar, idx) => {
            const cx = PAD_LEFT + colStep * idx + colStep / 2;
            const x = cx - barW / 2;
            const totalH = (bar.value / Math.max(1, maxVal)) * plotH;
            const overdueH =
              bar.overdue > 0 ? Math.min(totalH, (bar.overdue / Math.max(1, maxVal)) * plotH) : 0;
            const freshH = Math.max(0, totalH - overdueH);
            const topY = baseY - totalH;
            const isPeak = bar.day.date === peakBar.day.date && bar.value > 0;
            const isActive = activeIdx === idx;
            const dimmed = activeIdx !== null && !isActive;

            return (
              <g
                key={`${subject}-${bar.day.date}`}
                style={{ "--bar-i": idx } as React.CSSProperties}
                className={`mw-ins-bar-col ${isActive ? "is-active" : ""} ${dimmed ? "is-dimmed" : ""}`}
                onMouseEnter={() => setActiveIdx(idx)}
                onClick={() => setActiveIdx((cur) => (cur === idx ? null : idx))}
                tabIndex={0}
                onFocus={() => setActiveIdx(idx)}
                onBlur={() => setActiveIdx(null)}
                role="button"
                aria-label={`${bar.day.label}（${bar.day.shortDate}）：知识卡 ${bar.day.cardsDue} 张，英语 ${bar.day.englishDue} 题`}
              >
                <rect
                  x={PAD_LEFT + colStep * idx}
                  y={PAD_TOP - 8}
                  width={colStep}
                  height={plotH + PAD_BOTTOM}
                  fill="transparent"
                />

                {isActive && (
                  <rect
                    x={x - 5}
                    y={PAD_TOP - 4}
                    width={barW + 10}
                    height={plotH + 4}
                    rx={8}
                    className="mw-ins-col-hover-bg"
                  />
                )}

                {/* Regular due portion */}
                {freshH > 0 && (
                  <rect
                    x={x}
                    y={topY}
                    width={barW}
                    height={Math.max(3, freshH - (overdueH > 0 ? 1.5 : 0))}
                    rx={5}
                    className={subject === "cards" ? "mw-ins-bar-card" : "mw-ins-bar-english"}
                  />
                )}

                {/* Overdue portion highlighted cleanly at base of today's bar */}
                {overdueH > 0 && (
                  <rect
                    x={x}
                    y={baseY - overdueH}
                    width={barW}
                    height={Math.max(3, overdueH)}
                    rx={3}
                    className="mw-ins-bar-overdue"
                  />
                )}

                <text
                  x={cx}
                  y={Math.max(13, topY - 7)}
                  textAnchor="middle"
                  className={`mw-ins-bar-value ${isPeak ? "is-warn" : ""}`}
                >
                  {bar.value}
                </text>

                <text
                  x={cx}
                  y={baseY + 15}
                  textAnchor="middle"
                  className={`mw-ins-axis-label ${idx === 0 ? "is-today" : ""}`}
                >
                  {bar.day.label}
                </text>
                <text x={cx} y={baseY + 29} textAnchor="middle" className="mw-ins-axis-sublabel">
                  {bar.day.shortDate}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      <footer className="mw-ins-chart-footer">
        {inspected ? (
          <div className="mw-ins-readout">
            <strong className="mw-ins-readout-date">
              {inspected.day.label} {inspected.day.shortDate}
            </strong>
            <span className="mw-ins-readout-chip is-card">
              知识卡 {inspected.day.cardsDue} 张
              {inspected.day.cardsOverdue > 0 ? `（含逾期 ${inspected.day.cardsOverdue}）` : ""}
            </span>
            <span className="mw-ins-readout-chip is-english">
              英语 {inspected.day.englishDue} 题
              {inspected.day.englishOverdue > 0 ? `（含逾期 ${inspected.day.englishOverdue}）` : ""}
            </span>
          </div>
        ) : (
          <div className="mw-ins-readout">
            <span className="mw-ins-legend-dot is-overdue">已逾期</span>
            <span className="mw-ins-readout-hint">
              未来 14 天预计累计到期 <strong>{total14d}</strong> {unit} · 悬停看当日拆分
            </span>
          </div>
        )}
      </footer>
    </section>
  );
};
