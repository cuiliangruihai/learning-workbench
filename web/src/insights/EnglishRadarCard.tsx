import React, { useMemo, useState } from "react";
import { ArrowUpRight, BookOpenCheck } from "lucide-react";
import type { EnglishProgressSummary } from "./types";

export interface EnglishRadarCardProps {
  progress: EnglishProgressSummary;
  onOpenEnglish: (skillKey?: string) => void;
}

const CX = 98;
const CY = 96;
const MAX_R = 64;
const LABEL_R = 82;

function polarPoint(index: number, total: number, radius: number): { x: number; y: number } {
  const angle = -Math.PI / 2 + (index * 2 * Math.PI) / total;
  return {
    x: CX + Math.cos(angle) * radius,
    y: CY + Math.sin(angle) * radius,
  };
}

function polygonPoints(values: readonly number[], maxRadius: number): string {
  return values
    .map((pct, i) => {
      const r = (Math.max(0, Math.min(100, pct)) / 100) * maxRadius;
      const p = polarPoint(i, values.length, r);
      return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
    })
    .join(" ");
}

export const EnglishRadarCard: React.FC<EnglishRadarCardProps> = ({ progress, onOpenEnglish }) => {
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const skills = progress.skills;
  const count = skills.length;

  const rings = useMemo(() => {
    return [33, 66, 100].map((level) => ({
      level,
      points: polygonPoints(
        Array.from({ length: count }, () => level),
        MAX_R,
      ),
    }));
  }, [count]);

  const dataPolygon = useMemo(
    () =>
      polygonPoints(
        skills.map((s) => s.masteryPercent),
        MAX_R,
      ),
    [skills],
  );

  const vertices = useMemo(
    () =>
      skills.map((skill, idx) => {
        const axisEnd = polarPoint(idx, count, MAX_R);
        const labelPos = polarPoint(idx, count, LABEL_R);
        const valuePos = polarPoint(idx, count, (skill.masteryPercent / 100) * MAX_R);
        return { skill, axisEnd, labelPos, valuePos };
      }),
    [count, skills],
  );

  const masteredPct = Math.round((progress.masteredWords / Math.max(1, progress.totalWords)) * 100);
  const includedPct =
    ((progress.masteredWords + progress.learningWords) / Math.max(1, progress.totalWords)) * 100;

  return (
    <section
      className="mw-ins-card mw-ins-hero-card"
      aria-label="英语五维能力与词书掌握"
      data-testid="insights-english-radar"
    >
      <header className="mw-ins-card-head">
        <div className="mw-ins-card-title-wrap">
          <div className="mw-ins-title-with-icon">
            <BookOpenCheck size={15} className="is-english-ink" aria-hidden="true" />
            <h2>英语能力与词书</h2>
          </div>
          <span className="mw-ins-card-sub">
            {progress.wordBookName} · 今日待刷 <strong>{progress.dueTodayTotal}</strong> 题
            {progress.overdueTotal > 0 ? `（含逾期 ${progress.overdueTotal}）` : ""}
          </span>
        </div>

        <button
          type="button"
          className="mw-ins-action-pill is-english"
          onClick={() => onOpenEnglish()}
        >
          <span>去练词</span>
          <ArrowUpRight size={13} aria-hidden="true" />
        </button>
      </header>

      {/* Radar Pentagon + 5-Skill Breakdown Side-by-Side */}
      <div className="mw-ins-radar-layout" onMouseLeave={() => setHoveredKey(null)}>
        <div className="mw-ins-radar-wrap">
          <svg
            className="mw-ins-radar-svg"
            viewBox="0 0 196 190"
            role="img"
            aria-label="英语阅读、听力、拼写、口语、使用五维掌握雷达图"
          >
            {/* Concentric pentagon grid */}
            {rings.map((ring) => (
              <polygon key={ring.level} points={ring.points} className="mw-ins-radar-grid" />
            ))}

            {/* Spokes */}
            {vertices.map(({ skill, axisEnd }) => (
              <line
                key={`spoke-${skill.key}`}
                x1={CX}
                y1={CY}
                x2={axisEnd.x}
                y2={axisEnd.y}
                className="mw-ins-radar-spoke"
              />
            ))}

            {/* Mastery polygon */}
            <polygon points={dataPolygon} className="mw-ins-radar-area" />

            {/* Interactive vertices & axis labels */}
            {vertices.map(({ skill, labelPos, valuePos }) => {
              const isActive = hoveredKey === skill.key;
              return (
                <g
                  key={skill.key}
                  className="mw-ins-radar-vertex-group"
                  onMouseEnter={() => setHoveredKey(skill.key)}
                  onClick={() => onOpenEnglish(skill.key)}
                >
                  <circle
                    cx={valuePos.x}
                    cy={valuePos.y}
                    r={isActive ? 5 : 3.4}
                    className={`mw-ins-radar-dot ${isActive ? "is-active" : ""} ${
                      skill.masteryPercent < 45 ? "is-low" : ""
                    }`}
                  />
                  <text
                    x={labelPos.x}
                    y={labelPos.y + 3.5}
                    textAnchor="middle"
                    className={`mw-ins-radar-label ${isActive ? "is-active" : ""}`}
                  >
                    {skill.label}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>

        <div className="mw-ins-radar-list">
          {skills.map((skill) => {
            const isActive = hoveredKey === skill.key;
            const isWeak = skill.masteryPercent < 45;
            return (
              <button
                key={skill.key}
                type="button"
                className={`mw-ins-radar-skill-row ${isActive ? "is-active" : ""}`}
                onMouseEnter={() => setHoveredKey(skill.key)}
                onClick={() => onOpenEnglish(skill.key)}
              >
                <span className="mw-ins-radar-skill-name">{skill.label}</span>
                <div className="mw-ins-skill-track" aria-hidden="true">
                  <span
                    className={`mw-ins-skill-fill ${isWeak ? "is-low" : ""}`}
                    style={{ width: `${skill.masteryPercent}%` }}
                  />
                </div>
                <span className={`mw-ins-radar-skill-pct ${isWeak ? "is-low" : ""}`}>
                  {skill.masteryPercent}%
                </span>
                <span className="mw-ins-radar-skill-acc">对 {skill.accuracyRate}%</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Wordbook Layered Progress Bar */}
      <div className="mw-ins-wordbook-bar-wrap">
        <div className="mw-ins-wordbook-meta">
          <span>
            已掌握 <strong>{progress.masteredWords.toLocaleString()}</strong> /{" "}
            {progress.totalWords.toLocaleString()} 词（{masteredPct}%）
          </span>
          <span>
            在学 {progress.learningWords} · 未开 {progress.unstartedWords.toLocaleString()}
          </span>
        </div>
        <div className="mw-ins-layered-track" aria-hidden="true">
          <span className="mw-ins-layered-included" style={{ width: `${includedPct}%` }} />
          <span className="mw-ins-layered-mastered" style={{ width: `${masteredPct}%` }} />
        </div>
      </div>
    </section>
  );
};
