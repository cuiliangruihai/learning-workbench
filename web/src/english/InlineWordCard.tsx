import React from "react";
import { ArrowRight, Check, Volume2, X } from "lucide-react";
import { SKILL_LABELS, type EnglishAnySkill, type EnglishItem } from "./types";

export interface InlineWordCardProps {
  item: EnglishItem;
  skill: EnglishAnySkill;
  scoreBefore?: number;
  scoreAfter?: number;
  scoreDelta?: number;
  linkedSkill?: EnglishAnySkill | null;
  linkedDelta?: number;
  outcome?: "correct" | "wrong" | null;
  submitting?: boolean;
  audioPlaying?: boolean;
  onPlayAudio: () => void;
  onContinue?: () => void;
  continueLabel?: string;
  continueDisabled?: boolean;
  speakingActions?: {
    onKnown: () => void;
    onUnknown: () => void;
  };
}

function highlightTarget(sentence: string, target: string): React.ReactNode {
  const clean = target.trim();
  if (!clean) return sentence;
  const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(\\b${escaped}\\b)`, "gi");
  const parts = sentence.split(re);
  if (parts.length <= 1) return sentence;
  return parts.map((part, idx) =>
    part.toLowerCase() === clean.toLowerCase() ? (
      <mark key={idx} className="eng-card-mark">
        {part}
      </mark>
    ) : (
      <React.Fragment key={idx}>{part}</React.Fragment>
    ),
  );
}

export const InlineWordCard: React.FC<InlineWordCardProps> = ({
  item,
  skill,
  scoreBefore,
  scoreAfter,
  scoreDelta,
  linkedSkill,
  linkedDelta,
  outcome,
  submitting = false,
  audioPlaying = false,
  onPlayAudio,
  onContinue,
  continueLabel = "下一题",
  continueDisabled = false,
  speakingActions,
}) => {
  const skillLabel = SKILL_LABELS[skill];
  const syllables =
    Array.isArray(item.phonetic_parts) && item.phonetic_parts.length > 1
      ? item.phonetic_parts.map((p) => p.syllable).filter(Boolean)
      : null;
  const delta =
    scoreDelta !== undefined
      ? scoreDelta
      : scoreAfter !== undefined && scoreBefore !== undefined
        ? scoreAfter - scoreBefore
        : 0;

  return (
    <section
      className={`eng-word-card ${outcome ? `is-${outcome}` : ""}`}
      aria-label="单词核对"
      data-testid="eng-inline-word-card"
    >
      <div className="eng-word-card-head">
        <div className="eng-word-card-term">
          <span className="eng-syllables" aria-label={item.text}>
            {syllables
              ? syllables.map((part, index) => (
                  <React.Fragment key={`${part}-${index}`}>
                    {index > 0 && (
                      <span className="eng-syllable-dot" aria-hidden="true">
                        ·
                      </span>
                    )}
                    <span>{part}</span>
                  </React.Fragment>
                ))
              : item.text}
          </span>
          {item.phonetic && <span className="eng-phonetic">{item.phonetic}</span>}
        </div>

        <button
          type="button"
          className={`eng-icon-ghost ${audioPlaying ? "is-active" : ""}`}
          onClick={onPlayAudio}
          title="播放发音（R）"
          aria-label="播放发音"
        >
          <Volume2 size={15} aria-hidden="true" />
        </button>
      </div>

      {item.meaning_zh && <p className="eng-word-card-meaning">{item.meaning_zh}</p>}

      {item.example_sentence && (
        <div className="eng-word-card-example">
          <p className="eng-example-en">{highlightTarget(item.example_sentence, item.text)}</p>
          {item.example_translation && <p className="eng-example-zh">{item.example_translation}</p>}
        </div>
      )}

      <div className="eng-word-card-foot">
        <span
          className="eng-score-inline"
          aria-label={delta !== 0 ? `${skillLabel}能力变化` : `${skillLabel}熟练度`}
        >
          <span>{skillLabel}</span>
          {scoreAfter !== undefined && scoreBefore !== undefined ? (
            <code>
              {scoreBefore} → <strong>{scoreAfter}</strong>
            </code>
          ) : scoreAfter !== undefined ? (
            <code>
              <strong>{scoreAfter}</strong>
            </code>
          ) : null}
          {delta !== 0 && (
            <em className={delta > 0 ? "is-up" : "is-down"}>{delta > 0 ? `+${delta}` : delta}</em>
          )}
          {linkedSkill && linkedDelta ? (
            <span className="eng-linked-score">
              · {SKILL_LABELS[linkedSkill]} {linkedDelta > 0 ? `+${linkedDelta}` : linkedDelta}
            </span>
          ) : null}
        </span>

        {speakingActions ? (
          <div className="eng-speaking-rating">
            <button
              type="button"
              className="eng-btn eng-btn-primary"
              aria-disabled={submitting || undefined}
              onClick={() => {
                if (!submitting) speakingActions.onKnown();
              }}
            >
              <Check size={14} aria-hidden="true" />
              <span>会说</span>
            </button>
            <button
              type="button"
              className="eng-btn eng-btn-ghost"
              aria-disabled={submitting || undefined}
              onClick={() => {
                if (!submitting) speakingActions.onUnknown();
              }}
            >
              <X size={14} aria-hidden="true" />
              <span>不会</span>
            </button>
          </div>
        ) : onContinue ? (
          <button
            type="button"
            className="eng-btn eng-btn-primary"
            onClick={() => {
              if (!continueDisabled && !submitting) onContinue();
            }}
            disabled={continueDisabled}
            aria-disabled={(!continueDisabled && submitting) || undefined}
          >
            <span>{continueLabel}</span>
            {!continueDisabled && <ArrowRight size={14} aria-hidden="true" />}
          </button>
        ) : null}
      </div>
    </section>
  );
};
