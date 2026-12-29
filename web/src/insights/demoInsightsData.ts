import type {
  DeckProgressItem,
  EnglishProgressSummary,
  InsightsSnapshot,
  MistakeCauseItem,
  ReviewForecastDay,
} from "./types";

const WEEKDAYS_ZH = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function formatIsoDate(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function formatShortDate(d: Date): string {
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function buildForecast7d(anchorDate: Date): ReviewForecastDay[] {
  // Day 0 matches Home demo counts (15 cards + 30 English)
  const plan = [
    { cardsDue: 15, englishDue: 30, cardsOverdue: 4, englishOverdue: 8 },
    { cardsDue: 14, englishDue: 34, cardsOverdue: 0, englishOverdue: 0 },
    { cardsDue: 19, englishDue: 38, cardsOverdue: 0, englishOverdue: 0 },
    { cardsDue: 28, englishDue: 62, cardsOverdue: 0, englishOverdue: 0 },
    { cardsDue: 16, englishDue: 35, cardsOverdue: 0, englishOverdue: 0 },
    { cardsDue: 11, englishDue: 26, cardsOverdue: 0, englishOverdue: 0 },
    { cardsDue: 9, englishDue: 22, cardsOverdue: 0, englishOverdue: 0 },
  ];

  return plan.map((row, idx) => {
    const d = new Date(anchorDate);
    d.setHours(12, 0, 0, 0);
    d.setDate(d.getDate() + idx);
    return {
      date: formatIsoDate(d),
      label: idx === 0 ? "今天" : idx === 1 ? "明天" : WEEKDAYS_ZH[d.getDay()],
      shortDate: formatShortDate(d),
      cardsDue: row.cardsDue,
      englishDue: row.englishDue,
      cardsOverdue: row.cardsOverdue,
      englishOverdue: row.englishOverdue,
    };
  });
}

const DEMO_DECK_PROGRESS: DeckProgressItem[] = [
  {
    deckPath: "#flashcards/考研数学/微积分",
    name: "微积分",
    group: "考研数学",
    masteredCount: 38,
    learningCount: 11,
    unseenCount: 5,
    totalCards: 54,
    accuracyRate: 84,
    forgotTotal: 26,
  },
  {
    deckPath: "#flashcards/计算机基础/操作系统",
    name: "操作系统",
    group: "计算机基础",
    masteredCount: 31,
    learningCount: 8,
    unseenCount: 4,
    totalCards: 43,
    accuracyRate: 89,
    forgotTotal: 12,
  },
  {
    deckPath: "#flashcards/考研数学/线性代数",
    name: "线性代数",
    group: "考研数学",
    masteredCount: 27,
    learningCount: 9,
    unseenCount: 3,
    totalCards: 39,
    accuracyRate: 82,
    forgotTotal: 17,
  },
  {
    deckPath: "#flashcards/机器学习/核心概念",
    name: "核心概念",
    group: "机器学习",
    masteredCount: 19,
    learningCount: 7,
    unseenCount: 6,
    totalCards: 32,
    accuracyRate: 91,
    forgotTotal: 8,
  },
];

const DEMO_ENGLISH_PROGRESS: EnglishProgressSummary = {
  wordBookName: "CET4/6 词汇表",
  totalWords: 6671,
  masteredWords: 2389,
  learningWords: 167,
  unstartedWords: 4115,
  dueTodayTotal: 30,
  overdueTotal: 8,
  skills: [
    {
      key: "reading",
      label: "阅读",
      masteryPercent: 93,
      accuracyRate: 86,
    },
    {
      key: "listening",
      label: "听力",
      masteryPercent: 56,
      accuracyRate: 74,
    },
    {
      key: "spelling",
      label: "拼写",
      masteryPercent: 45,
      accuracyRate: 69,
    },
    {
      key: "speaking",
      label: "口语",
      masteryPercent: 32,
      accuracyRate: 64,
    },
    {
      key: "usage",
      label: "使用",
      masteryPercent: 27,
      accuracyRate: 71,
    },
  ],
};

const DEMO_ENGLISH_MISTAKE_CAUSES: MistakeCauseItem[] = [
  {
    id: "cause-meaning",
    label: "词义记混",
    hint: "阅读选义与近义词区分出错",
    count: 184,
    sharePercent: 35,
    targetSkill: "reading",
  },
  {
    id: "cause-listening",
    label: "听音辨词",
    hint: "连读弱读或熟词听不出来",
    count: 132,
    sharePercent: 25,
    targetSkill: "listening",
  },
  {
    id: "cause-speaking",
    label: "口语卡壳",
    hint: "看得懂但主动说不出来",
    count: 116,
    sharePercent: 22,
    targetSkill: "speaking",
  },
  {
    id: "cause-spelling",
    label: "拼写漏字母",
    hint: "双写与词缀拼写易错",
    count: 98,
    sharePercent: 18,
    targetSkill: "spelling",
  },
];

export function createDemoInsightsSnapshot(anchorDate: Date = new Date()): InsightsSnapshot {
  const forecast7d = buildForecast7d(anchorDate);
  const today = forecast7d[0];

  const masteredCount = DEMO_DECK_PROGRESS.reduce((s, d) => s + d.masteredCount, 0);
  const learningCount = DEMO_DECK_PROGRESS.reduce((s, d) => s + d.learningCount, 0);
  const unseenCount = DEMO_DECK_PROGRESS.reduce((s, d) => s + d.unseenCount, 0);
  const totalCards = DEMO_DECK_PROGRESS.reduce((s, d) => s + d.totalCards, 0);

  const totalCardForgot = DEMO_DECK_PROGRESS.reduce((s, d) => s + d.forgotTotal, 0);
  const cardMistakeByDeck: MistakeCauseItem[] = [...DEMO_DECK_PROGRESS]
    .sort((a, b) => b.forgotTotal - a.forgotTotal)
    .map((deck) => ({
      id: `deck-forgot-${deck.deckPath}`,
      label: deck.name,
      hint: `${deck.group} · 答对率 ${deck.accuracyRate}%`,
      count: deck.forgotTotal,
      sharePercent: Math.round((deck.forgotTotal / Math.max(1, totalCardForgot)) * 100),
      targetDeckPath: deck.deckPath,
    }));

  const cards7d = forecast7d.reduce((s, d) => s + d.cardsDue, 0);
  const english7d = forecast7d.reduce((s, d) => s + d.englishDue, 0);

  return {
    cardsSummary: {
      masteredCount,
      learningCount,
      unseenCount,
      totalCards,
      dueToday: today.cardsDue,
      overdueCount: today.cardsOverdue,
    },
    deckProgress: DEMO_DECK_PROGRESS,
    englishProgress: DEMO_ENGLISH_PROGRESS,
    forecast7d,
    forecast14dTotals: {
      cardsDue: cards7d + 66,
      englishDue: english7d + 137,
    },
    englishMistakeCauses: DEMO_ENGLISH_MISTAKE_CAUSES,
    cardMistakeByDeck,
  };
}
