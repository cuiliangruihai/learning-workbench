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
  subject?: string;
  masteredCount: number;
  learningCount: number;
  unseenCount: number;
  totalCards: number;
  forgotTotal: number;
}

export interface EnglishSkillStat {
  key: "reading" | "listening" | "spelling" | "speaking" | "usage";
  label: string;
  masteryPercent: number; // 0..100 radar axis value
}

export interface EnglishProgressSummary {
  wordBookName: string;
  totalWords: number;
  masteredWords: number;
  learningWords: number;
  unstartedWords: number;
  dueTodayTotal: number;
  overdueTotal: number;
  available?: boolean;
  skills: EnglishSkillStat[];
}

export interface MistakeCauseItem {
  id: string;
  label: string;
  count: number;
  sharePercent: number;
}

export interface FsrsCalibrationSummary {
  algorithm: string;
  sampleSize: number;
  desiredRetention: number;
  recommendedRetention: number | null;
  observedRetention: number | null;
  predictedRetention: number | null;
  logLoss: number | null;
  brierScore: number | null;
  avgStabilityDays: number | null;
  avgDifficulty: number | null;
  weightsAdapted: boolean;
}

export interface InsightsSnapshot {
  source?: "vault" | "mock";
  isRealData?: boolean;
  generatedAt?: string;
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
  fsrsCalibration?: FsrsCalibrationSummary;
}

export type SignalCategory = "signal" | "precondition" | "execution" | "memory";

export interface SignalMistakeReasonItem {
  reason: string;
  signalCategory: SignalCategory;
  count: number;
  sharePercent: number;
  questionIds: string[];
  topSubjects: string[];
}

export interface WeakKnowledgeLinkItem {
  link: string;
  mistakeCount: number;
  attemptCount: number;
  errorRate: number;
  topReasons: string[];
  questionIds: string[];
}

export interface SignalClusterItem {
  id: string;
  subject: string;
  deck: string;
  reason: string;
  signalCategory: SignalCategory;
  mistakeCount: number;
  activeMistakeQuestions: number;
  hintAssistedCount: number;
  knowledgeLinks: string[];
  questionIds: string[];
  sampleStems: string[];
}

export interface SignalTransferMetrics {
  unfamiliarFirstAttempts: number;
  unfamiliarIndependentCorrect: number;
  unfamiliarTransferRate: number | null;
  variantFirstAttempts: number;
  variantIndependentCorrect: number;
  variantTransferRate: number | null;
  hintDependencyRate: number | null;
}

export interface DeckWeaknessItem {
  sourcePath: string;
  subject: string;
  deck: string;
  attemptCount: number;
  mistakeCount: number;
  activeMistakes: number;
  errorRate: number;
  topReason: string | null;
}

export interface SignalDiagnosticsSnapshot {
  source: "vault" | "mock";
  isRealData: boolean;
  generatedAt: string;
  totalAttempts: number;
  totalMistakes: number;
  mistakeReasons: SignalMistakeReasonItem[];
  weakKnowledgeLinks: WeakKnowledgeLinkItem[];
  signalClusters: SignalClusterItem[];
  transferMetrics: SignalTransferMetrics;
  deckWeaknesses: DeckWeaknessItem[];
}
