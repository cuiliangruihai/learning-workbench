import React, { useRef, useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { useSlidingIndicator } from "@/design-system";
import type { MistakeCauseItem, StudySubjectTab } from "./types";

export interface MistakeBreakdownCardProps {
  englishCauses: readonly MistakeCauseItem[];
  cardByDeck: readonly MistakeCauseItem[];
  onOpenDeckReview: (deckPath?: string) => void;
  onOpenEnglish: (skillKey?: string) => void;
}

export const MistakeBreakdownCard: React.FC<MistakeBreakdownCardProps> = ({
  englishCauses,
  cardByDeck,
  onOpenDeckReview,
  onOpenEnglish,
}) => {
  const [tab, setTab] = useState<StudySubjectTab>("english");
  const segRef = useRef<HTMLDivElement | null>(null);
  const segGlider = useSlidingIndicator(segRef, tab, {
    selector: ".mw-ins-seg-btn.is-active",
  });
  const items = tab === "english" ? englishCauses : cardByDeck;
  const maxShare = Math.max(1, ...items.map((i) => i.sharePercent));
  const totalCount = items.reduce((s, i) => s + i.count, 0);

  return (
    <section
      className="mw-ins-card mw-ins-cause-card"
      aria-label="错因与薄弱分布"
      data-testid="insights-mistake-causes"
    >
      <header className="mw-ins-card-head">
        <div className="mw-ins-card-title-wrap">
          <h2>错因分布</h2>
          <span className="mw-ins-card-sub">
            {tab === "english" ? `英语错题 ${totalCount} 次` : `知识卡遗忘 ${totalCount} 次`}
          </span>
        </div>

        <div
          ref={segRef}
          className={`mw-ins-segmented wb-sliding-track ${segGlider.visible ? "has-glider" : ""}`}
          role="tablist"
          aria-label="错因来源切换"
        >
          {segGlider.visible && (
            <span
              className={`mw-ins-seg-glider wb-sliding-pill ${segGlider.animated ? "is-animated" : ""}`}
              style={segGlider.style}
              aria-hidden="true"
            />
          )}
          <button
            type="button"
            role="tab"
            aria-selected={tab === "english"}
            className={`mw-ins-seg-btn ${tab === "english" ? "is-active" : ""} is-tone-english`}
            onClick={() => setTab("english")}
          >
            英语错因
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "cards"}
            className={`mw-ins-seg-btn ${tab === "cards" ? "is-active" : ""} is-tone-cards`}
            onClick={() => setTab("cards")}
          >
            卡片学科
          </button>
        </div>
      </header>

      <div key={tab} className="mw-ins-cause-list">
        {items.map((item, idx) => (
          <button
            key={item.id}
            type="button"
            style={{ "--row-i": idx } as React.CSSProperties}
            className="mw-ins-cause-row"
            onClick={() => {
              if (item.targetDeckPath) onOpenDeckReview(item.targetDeckPath);
              else onOpenEnglish(item.targetSkill);
            }}
          >
            <div className="mw-ins-cause-top">
              <div className="mw-ins-cause-label-wrap">
                <strong>{item.label}</strong>
                <span>{item.hint}</span>
              </div>
              <div className="mw-ins-cause-right">
                <strong>{item.count} 次</strong>
                <em>{item.sharePercent}%</em>
                <ArrowUpRight size={13} className="mw-ins-jump-icon" aria-hidden="true" />
              </div>
            </div>
            <div className="mw-ins-cause-track" aria-hidden="true">
              <span
                className={`mw-ins-cause-fill ${tab === "cards" ? "is-card" : "is-english"} ${
                  idx === 0 ? "is-top" : ""
                }`}
                style={{ width: `${(item.sharePercent / maxShare) * 100}%` }}
              />
            </div>
          </button>
        ))}
      </div>
    </section>
  );
};
