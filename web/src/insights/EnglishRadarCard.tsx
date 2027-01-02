import React from "react";
import { BookOpenCheck } from "lucide-react";
import type { EnglishProgressSummary } from "./types";

export interface EnglishRadarCardProps {
  progress: EnglishProgressSummary;
}

const WEAK_SKILL_THRESHOLD = 45;

export const EnglishRadarCard: React.FC<EnglishRadarCardProps> = ({ progress }) => {
  const total = Math.max(1, progress.totalWords);
  const masteredPct = Math.round((progress.masteredWords / total) * 100);
  const masteredWidth = (progress.masteredWords / total) * 100;
  const learningWidth = (progress.learningWords / total) * 100;

  return (
    <section
      className="mw-ins-card mw-ins-mastery-card"
      aria-label="英语"
      data-testid="insights-english-radar"
    >
      <header className="mw-ins-stat-top">
        <div className="mw-ins-title-with-icon">
          <BookOpenCheck
            size={16}
            strokeWidth={1.6}
            className="mw-ins-icon is-english"
            aria-hidden="true"
          />
          <h2>英语</h2>
          <span className="mw-ins-tag">{progress.wordBookName}</span>
        </div>

        <div className="mw-ins-head-badges">
          <span className="mw-ins-chip">
            待练 <strong>{progress.dueTodayTotal}</strong>
          </span>
          {progress.overdueTotal > 0 ? (
            <span className="mw-ins-pill is-wait">逾期 {progress.overdueTotal}</span>
          ) : null}
        </div>
      </header>

      <div className="mw-ins-stat-kpi">
        <strong className="mw-ins-stat-num">{masteredPct}%</strong>
        <span className="mw-ins-stat-unit">
          {progress.masteredWords.toLocaleString()} / {progress.totalWords.toLocaleString()} 已掌握
        </span>
      </div>

      <div className="mw-ins-bar is-lg" aria-hidden="true">
        {masteredWidth > 0 ? (
          <span
            className="mw-ins-bar-fill is-english is-lead"
            style={{ width: `${masteredWidth}%` }}
          />
        ) : null}
        {learningWidth > 0 ? (
          <span
            className={`mw-ins-bar-fill is-english-soft ${masteredWidth <= 0 ? "is-lead" : ""}`}
            style={{ width: `${learningWidth}%` }}
          />
        ) : null}
      </div>

      <div className="mw-ins-breakdown-strip">
        <span className="mw-ins-breakdown-item">
          <span className="mw-ins-swatch is-english" aria-hidden="true" />
          <span className="mw-ins-breakdown-label">已掌握</span>
          <strong>{progress.masteredWords.toLocaleString()}</strong>
        </span>
        <span className="mw-ins-breakdown-item">
          <span className="mw-ins-swatch is-english-soft" aria-hidden="true" />
          <span className="mw-ins-breakdown-label">学习中</span>
          <strong>{progress.learningWords.toLocaleString()}</strong>
        </span>
        <span className="mw-ins-breakdown-item">
          <span className="mw-ins-swatch is-unseen" aria-hidden="true" />
          <span className="mw-ins-breakdown-label">未开始</span>
          <strong>{progress.unstartedWords.toLocaleString()}</strong>
        </span>
      </div>

      <div className="mw-ins-list-section" aria-label="英语技能分布">
        {progress.skills.map((skill, idx) => {
          const isWeak = skill.masteryPercent < WEAK_SKILL_THRESHOLD;
          const fillClass = isWeak ? "is-wait" : "is-english";
          return (
            <div
              key={skill.key}
              className="mw-ins-progress-row"
              style={{ "--row-i": idx } as React.CSSProperties}
            >
              <div className="mw-ins-progress-row-top">
                <span className="mw-ins-row-name-group">
                  <span className="mw-ins-row-name">{skill.label}</span>
                  {isWeak ? <span className="mw-ins-pill is-wait">薄弱</span> : null}
                </span>
                <span className={`mw-ins-row-metric ${isWeak ? "is-wait-text" : ""}`}>
                  <strong>{skill.masteryPercent}%</strong>
                </span>
              </div>
              <div className="mw-ins-bar" aria-hidden="true">
                {skill.masteryPercent > 0 ? (
                  <span
                    className={`mw-ins-bar-fill ${fillClass} is-lead`}
                    style={{ width: `${Math.min(100, skill.masteryPercent)}%` }}
                  />
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
};
