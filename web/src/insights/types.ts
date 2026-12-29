export type StudySubjectTab = "cards" | "english";

export interface ReviewForecastDay {
  date: string;
  label: string; // 今天 / 明天 / 周一...
  shortDate: string; // 12/26
  cardsDue: number;
  englishDue: number;
  cardsOverdue: number;
  englishOverdue: number;
}

export interface DeckProgressItem {
  deckPath: string;
  name: string;
  group: string;
  masteredCount: number;
  learningCount: number;
  unseenCount: number;
  totalCards: number;
  accuracyRate: number; // 0..100
  forgotTotal: number;
}

export interface EnglishSkillStat {
  key: "reading" | "listening" | "spelling" | "speaking" | "usage";
  label: string;
  masteryPercent: number; // 0..100 radar axis value
  accuracyRate: number; // 0..100
}

export interface EnglishProgressSummary {
  wordBookName: string;
  totalWords: number;
  masteredWords: number;
  learningWords: number;
  unstartedWords: number;
  dueTodayTotal: number;
  overdueTotal: number;
  skills: EnglishSkillStat[];
}

export interface MistakeCauseItem {
  id: string;
  label: string;
  hint: string;
  count: number;
  sharePercent: number;
  targetDeckPath?: string;
  targetSkill?: EnglishSkillStat["key"];
}

export interface InsightsSnapshot {
  cardsSummary: {
    masteredCount: number;
    learningCount: number;
    unseenCount: number;
    totalCards: number;
    dueToday: number;
    overdueCount: number;
  };
  deckProgress: DeckProgressItem[];
  englishProgress: EnglishProgressSummary;
  forecast7d: ReviewForecastDay[];
  forecast14dTotals: {
    cardsDue: number;
    englishDue: number;
  };
  englishMistakeCauses: MistakeCauseItem[];
  cardMistakeByDeck: MistakeCauseItem[];
}
