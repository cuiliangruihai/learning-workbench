import {
  MS_PER_DAY,
  cardRetrievability,
  fitPersonalFsrsParams,
  isFsrsDue,
  roundTo,
} from './fsrs.mjs';

const WEEKDAYS_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

const SIGNAL_CATEGORY_BY_REASON = {
  切入点没想到: 'signal',
  条件遗漏: 'precondition',
  概念混淆: 'precondition',
  步骤不严密: 'execution',
  计算或语法失误: 'execution',
  记忆模糊: 'memory',
};

const VARIANT_BADGE_RE = /(迁移|变式|反例|陌生|综合)/;

function pad2(n) {
  return n < 10 ? `0${n}` : String(n);
}

function formatLocalIsoDate(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function formatShortDate(d) {
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function startOfLocalDayMs(date) {
  const d = new Date(date.getTime());
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function classifyMistakeSignalCategory(reason = '') {
  return SIGNAL_CATEGORY_BY_REASON[reason] || 'signal';
}

function isMasteredQuestion(progress) {
  if (!progress) return false;
  if (progress.mistakeActive) return false;
  const fsrs = progress.fsrs;
  if (fsrs?.enabled && fsrs.state === 'review' && (fsrs.stability || 0) >= 7) {
    return true;
  }
  const attempts = progress.attempts || [];
  if (attempts.length > 0) {
    const last = attempts[attempts.length - 1];
    if (last.outcome === 'correct' && !last.usedHint) {
      if (!fsrs?.enabled || fsrs.state === 'review') return true;
    }
  }
  return false;
}

function emptyEnglishProgress() {
  return {
    wordBookName: '',
    totalWords: 0,
    masteredWords: 0,
    learningWords: 0,
    unstartedWords: 0,
    dueTodayTotal: 0,
    overdueTotal: 0,
    available: false,
    skills: [
      { key: 'reading', label: '阅读', masteryPercent: 0 },
      { key: 'listening', label: '听力', masteryPercent: 0 },
      { key: 'spelling', label: '拼写', masteryPercent: 0 },
      { key: 'speaking', label: '口语', masteryPercent: 0 },
      { key: 'usage', label: '使用', masteryPercent: 0 },
    ],
  };
}

function normalizeEnglishSummary(raw) {
  if (!raw || typeof raw !== 'object') {
    return {
      englishProgress: emptyEnglishProgress(),
      englishMistakeCauses: [],
      englishForecast14d: Array(14).fill(0),
      englishOverdueToday: 0,
    };
  }
  const dueToday = Math.max(
    0,
    Number(raw.review_count ?? raw.dueTodayTotal ?? 0) || 0,
  );
  const overdueTotal = Math.max(
    0,
    Number(raw.overdue_review_count ?? raw.overdueTotal ?? 0) || 0,
  );
  const totalWords = Math.max(
    0,
    Number(
      raw.total_words ??
        raw.totalWords ??
        raw.plan_progress?.today_items?.total ??
        0,
    ) || 0,
  );
  const masteredWords = Math.max(
    0,
    Number(
      raw.mastered_words ??
        raw.masteredWords ??
        raw.plan_progress?.today_items?.completed ??
        0,
    ) || 0,
  );
  const learningWords = Math.max(
    0,
    Number(
      raw.learning_words ?? raw.learningWords ?? raw.review_item_count ?? 0,
    ) || 0,
  );
  const unstartedWords = Math.max(
    0,
    Number(
      raw.unstarted_words ??
        raw.unstartedWords ??
        Math.max(0, totalWords - masteredWords - learningWords),
    ) || 0,
  );

  const skillCounts = raw.skill_counts || {};
  const skillMastery = raw.skill_mastery || {};
  const skillSpecs = [
    ['reading', '阅读'],
    ['listening', '听力'],
    ['spelling', '拼写'],
    ['speaking', '口语'],
    ['usage', '使用'],
  ];
  const skills = skillSpecs.map(([key, label]) => {
    const explicit = Number(skillMastery[key]);
    if (Number.isFinite(explicit)) {
      return {
        key,
        label,
        masteryPercent: Math.max(0, Math.min(100, Math.round(explicit))),
      };
    }
    const pending = Math.max(0, Number(skillCounts[key] ?? 0) || 0);
    const completed = Math.max(
      0,
      Number(raw.plan_progress?.today_items?.completed ?? 0) || 0,
    );
    const denom = pending + completed;
    const masteryPercent =
      denom > 0 ? Math.round((completed / denom) * 100) : 0;
    return { key, label, masteryPercent };
  });

  const englishMistakeCauses = [];
  if (Array.isArray(raw.mistake_causes)) {
    const totalCause = raw.mistake_causes.reduce(
      (sum, item) => sum + Math.max(0, Number(item.count || 0)),
      0,
    );
    for (const item of raw.mistake_causes) {
      const count = Math.max(0, Number(item.count || 0));
      if (!count) continue;
      englishMistakeCauses.push({
        id: String(item.id || item.label || englishMistakeCauses.length),
        label: String(item.label || item.id || '其他'),
        count,
        sharePercent: Math.round((count / Math.max(1, totalCause)) * 100),
      });
    }
  } else {
    const pendingSkills = skillSpecs
      .map(([key, label]) => ({
        key,
        label: `${label}待巩固`,
        count: Math.max(0, Number(skillCounts[key] ?? 0) || 0),
      }))
      .filter((s) => s.count > 0)
      .sort((a, b) => b.count - a.count);
    const sum = pendingSkills.reduce((s, item) => s + item.count, 0);
    for (const item of pendingSkills) {
      englishMistakeCauses.push({
        id: `english-skill-${item.key}`,
        label: item.label,
        count: item.count,
        sharePercent: Math.round((item.count / Math.max(1, sum)) * 100),
      });
    }
  }

  const englishForecast14d = Array(14).fill(0);
  if (Array.isArray(raw.forecast_14d)) {
    for (let i = 0; i < 14; i++) {
      englishForecast14d[i] = Math.max(0, Number(raw.forecast_14d[i] || 0));
    }
  } else {
    englishForecast14d[0] = dueToday;
  }

  return {
    englishProgress: {
      wordBookName: String(
        raw.word_book_name || raw.wordBookName || '英语词汇',
      ),
      totalWords,
      masteredWords,
      learningWords,
      unstartedWords,
      dueTodayTotal: dueToday,
      overdueTotal,
      available: true,
      skills,
    },
    englishMistakeCauses,
    englishForecast14d,
    englishOverdueToday: overdueTotal,
  };
}

function collectAttemptsByQuestion(state, fullAttempts = null) {
  const map = new Map();
  if (Array.isArray(fullAttempts) && fullAttempts.length > 0) {
    for (const attempt of fullAttempts) {
      const qid = attempt.questionId;
      if (!qid) continue;
      const list = map.get(qid) ?? [];
      list.push(attempt);
      map.set(qid, list);
    }
  }
  const progress = state?.progress || {};
  for (const [qid, entry] of Object.entries(progress)) {
    if (!Array.isArray(entry?.attempts) || entry.attempts.length === 0)
      continue;
    const existing = map.get(qid);
    if (!existing) {
      map.set(
        qid,
        entry.attempts.map((a) => ({ ...a, questionId: qid })),
      );
      continue;
    }
    const seenIds = new Set(existing.map((a) => a.id));
    for (const a of entry.attempts) {
      if (!seenIds.has(a.id)) existing.push({ ...a, questionId: qid });
    }
  }
  for (const list of map.values()) {
    list.sort(
      (a, b) => Date.parse(a.timestamp || 0) - Date.parse(b.timestamp || 0),
    );
  }
  return map;
}

export function buildInsightsSnapshot({
  source = 'vault',
  questions = [],
  state = { progress: {}, sessions: [] },
  attempts = null,
  englishToday = null,
  now = new Date(),
} = {}) {
  const nowMs = now.getTime();
  const todayStartMs = startOfLocalDayMs(now);
  const progressMap = state?.progress || {};
  const attemptsByQ = collectAttemptsByQuestion(state, attempts);

  const deckBuckets = new Map();
  const cardsDueByDay = Array(14).fill(0);
  let cardsOverdueToday = 0;
  let masteredCount = 0;
  let learningCount = 0;
  let unseenCount = 0;

  let stabilitySum = 0;
  let difficultySum = 0;
  let activeFsrsCards = 0;

  for (const q of questions) {
    const progress = Object.hasOwn(progressMap, q.id)
      ? progressMap[q.id]
      : undefined;
    const qAttempts = attemptsByQ.get(q.id) ?? [];
    const attempted = qAttempts.length > 0;
    const mastered = isMasteredQuestion(progress);
    const fsrs = progress?.fsrs;

    if (mastered) masteredCount++;
    else if (attempted || (fsrs?.enabled && fsrs.reps > 0)) learningCount++;
    else unseenCount++;

    const deckKey = q.sourcePath || `${q.subject}/${q.deck}`;
    let deck = deckBuckets.get(deckKey);
    if (!deck) {
      deck = {
        deckPath: deckKey,
        name: q.deck || q.sourceTitle || deckKey,
        subject: q.subject || '未分类',
        masteredCount: 0,
        learningCount: 0,
        unseenCount: 0,
        totalCards: 0,
        forgotTotal: 0,
      };
      deckBuckets.set(deckKey, deck);
    }
    deck.totalCards++;
    if (mastered) deck.masteredCount++;
    else if (attempted || (fsrs?.enabled && fsrs.reps > 0))
      deck.learningCount++;
    else deck.unseenCount++;

    const wrongOrPartialCount = qAttempts.filter(
      (a) => a.outcome === 'wrong' || a.outcome === 'partial',
    ).length;
    deck.forgotTotal += Math.max(
      wrongOrPartialCount,
      fsrs?.lapses || 0,
      progress?.mistakeActive ? 1 : 0,
    );

    if (fsrs?.enabled && fsrs.state !== 'new') {
      if (Number.isFinite(fsrs.stability) && fsrs.stability > 0) {
        stabilitySum += fsrs.stability;
        difficultySum += Number.isFinite(fsrs.difficulty) ? fsrs.difficulty : 5;
        activeFsrsCards++;
      }
      const dueMs = Date.parse(fsrs.due);
      if (Number.isFinite(dueMs)) {
        if (dueMs < todayStartMs) {
          cardsOverdueToday++;
          cardsDueByDay[0]++;
        } else {
          const dayIdx = Math.floor((dueMs - todayStartMs) / MS_PER_DAY);
          if (dayIdx >= 0 && dayIdx < 14) {
            cardsDueByDay[dayIdx]++;
          }
        }
      }
    } else if (isFsrsDue(fsrs, nowMs)) {
      cardsDueByDay[0]++;
    }
  }

  const deckProgress = Array.from(deckBuckets.values()).sort(
    (a, b) =>
      b.totalCards - a.totalCards || a.name.localeCompare(b.name, 'zh-CN'),
  );

  const totalForgot = deckProgress.reduce((sum, d) => sum + d.forgotTotal, 0);
  const cardMistakeByDeck = deckProgress
    .filter((d) => d.forgotTotal > 0)
    .sort((a, b) => b.forgotTotal - a.forgotTotal)
    .slice(0, 8)
    .map((deck) => ({
      id: `deck-forgot-${deck.deckPath}`,
      label: deck.name,
      count: deck.forgotTotal,
      sharePercent: Math.round(
        (deck.forgotTotal / Math.max(1, totalForgot)) * 100,
      ),
    }));

  const english = normalizeEnglishSummary(englishToday);

  const forecast7d = Array.from({ length: 7 }, (_, idx) => {
    const d = new Date(todayStartMs + idx * MS_PER_DAY);
    d.setHours(12, 0, 0, 0);
    return {
      date: formatLocalIsoDate(d),
      label: idx === 0 ? '今天' : idx === 1 ? '明天' : WEEKDAYS_ZH[d.getDay()],
      shortDate: formatShortDate(d),
      cardsDue: cardsDueByDay[idx],
      englishDue: english.englishForecast14d[idx],
      cardsOverdue: idx === 0 ? cardsOverdueToday : 0,
      englishOverdue: idx === 0 ? english.englishOverdueToday : 0,
    };
  });

  const allEvents = [];
  for (const list of attemptsByQ.values()) {
    for (const a of list) allEvents.push(a);
  }
  const calibration = fitPersonalFsrsParams(allEvents);

  // Average current retrievability across active FSRS cards for quick observability.
  let retrievabilitySum = 0;
  let retrievabilityCount = 0;
  for (const q of questions) {
    const fsrs = progressMap[q.id]?.fsrs;
    if (!fsrs?.enabled) continue;
    const r = cardRetrievability(fsrs, nowMs);
    if (r !== null) {
      retrievabilitySum += r;
      retrievabilityCount++;
    }
  }

  return {
    source,
    isRealData: true,
    generatedAt: now.toISOString(),
    cardsSummary: {
      masteredCount,
      learningCount,
      unseenCount,
      totalCards: questions.length,
      dueToday: cardsDueByDay[0],
      overdueCount: cardsOverdueToday,
    },
    deckProgress,
    englishProgress: english.englishProgress,
    forecast7d,
    forecast14dTotals: {
      cardsDue: cardsDueByDay.reduce((a, b) => a + b, 0),
      englishDue: english.englishForecast14d.reduce((a, b) => a + b, 0),
    },
    englishMistakeCauses: english.englishMistakeCauses,
    cardMistakeByDeck,
    fsrsCalibration: {
      algorithm: 'fsrs7',
      sampleSize: calibration.sampleSize,
      desiredRetention: calibration.desiredRetention,
      recommendedRetention: calibration.recommendedRetention,
      observedRetention: calibration.observedRetention,
      predictedRetention: calibration.predictedRetention,
      logLoss: calibration.logLoss,
      brierScore: calibration.brierScore,
      avgStabilityDays:
        activeFsrsCards > 0 ? roundTo(stabilitySum / activeFsrsCards, 2) : 0,
      avgDifficulty:
        activeFsrsCards > 0 ? roundTo(difficultySum / activeFsrsCards, 2) : 0,
      avgRetrievability:
        retrievabilityCount > 0
          ? roundTo(retrievabilitySum / retrievabilityCount, 4)
          : null,
      weightsAdapted: calibration.weightsAdapted,
    },
  };
}

export function buildSignalDiagnostics({
  source = 'vault',
  questions = [],
  state = { progress: {}, sessions: [] },
  attempts = null,
  now = new Date(),
} = {}) {
  const progressMap = state?.progress || {};
  const questionsById = new Map(questions.map((q) => [q.id, q]));
  const attemptsByQ = collectAttemptsByQuestion(state, attempts);

  let totalAttempts = 0;
  let totalMistakes = 0;
  let totalHintUsed = 0;

  let unfamiliarFirstAttempts = 0;
  let unfamiliarIndependentCorrect = 0;
  let variantFirstAttempts = 0;
  let variantIndependentCorrect = 0;

  const reasonStats = new Map();
  const linkStats = new Map();
  const clusterStats = new Map();
  const deckStats = new Map();

  for (const [questionId, list] of attemptsByQ.entries()) {
    if (!list.length) continue;
    const q = questionsById.get(questionId);
    const subject = q?.subject || '未分类';
    const deck = q?.deck || q?.sourceTitle || '未分组';
    const sourcePath = q?.sourcePath || `${subject}/${deck}`;
    const links = Array.isArray(q?.knowledgeLinks) ? q.knowledgeLinks : [];
    const activeMistake = Boolean(progressMap[questionId]?.mistakeActive);

    // First-attempt transfer stats (ADR-0007 unfamiliar / variant questions).
    const first = list[0];
    unfamiliarFirstAttempts++;
    const firstIndependentPass = first.outcome === 'correct' && !first.usedHint;
    if (firstIndependentPass) unfamiliarIndependentCorrect++;

    const isVariant = Boolean(
      q &&
      (VARIANT_BADGE_RE.test(q.sourceBadge || '') ||
        VARIANT_BADGE_RE.test(q.section || '') ||
        VARIANT_BADGE_RE.test(q.deck || '')),
    );
    if (isVariant) {
      variantFirstAttempts++;
      if (firstIndependentPass) variantIndependentCorrect++;
    }

    let deckEntry = deckStats.get(sourcePath);
    if (!deckEntry) {
      deckEntry = {
        sourcePath,
        subject,
        deck,
        attemptCount: 0,
        mistakeCount: 0,
        activeMistakes: 0,
        reasonCounts: new Map(),
      };
      deckStats.set(sourcePath, deckEntry);
    }
    if (activeMistake) deckEntry.activeMistakes++;

    for (const attempt of list) {
      totalAttempts++;
      deckEntry.attemptCount++;
      if (attempt.usedHint) totalHintUsed++;

      const isMistake =
        attempt.outcome === 'wrong' || attempt.outcome === 'partial';
      const reasons =
        Array.isArray(attempt.mistakeReasons) && attempt.mistakeReasons.length
          ? attempt.mistakeReasons
          : isMistake
            ? ['未归因错题']
            : [];

      if (isMistake) {
        totalMistakes++;
        deckEntry.mistakeCount++;
      }

      for (const link of links) {
        let entry = linkStats.get(link);
        if (!entry) {
          entry = {
            link,
            attemptCount: 0,
            mistakeCount: 0,
            reasonCounts: new Map(),
            questionIds: new Set(),
          };
          linkStats.set(link, entry);
        }
        entry.attemptCount++;
        entry.questionIds.add(questionId);
        if (isMistake) {
          entry.mistakeCount++;
          for (const reason of reasons) {
            entry.reasonCounts.set(
              reason,
              (entry.reasonCounts.get(reason) || 0) + 1,
            );
          }
        }
      }

      if (!isMistake && reasons.length === 0) continue;

      for (const reason of reasons) {
        deckEntry.reasonCounts.set(
          reason,
          (deckEntry.reasonCounts.get(reason) || 0) + 1,
        );

        let rEntry = reasonStats.get(reason);
        if (!rEntry) {
          rEntry = {
            reason,
            signalCategory: classifyMistakeSignalCategory(reason),
            count: 0,
            questionIds: new Set(),
            subjectCounts: new Map(),
          };
          reasonStats.set(reason, rEntry);
        }
        rEntry.count++;
        rEntry.questionIds.add(questionId);
        rEntry.subjectCounts.set(
          subject,
          (rEntry.subjectCounts.get(subject) || 0) + 1,
        );

        const clusterKey = `${subject}::${deck}::${reason}`;
        let cluster = clusterStats.get(clusterKey);
        if (!cluster) {
          cluster = {
            id: clusterKey,
            subject,
            deck,
            reason,
            signalCategory: classifyMistakeSignalCategory(reason),
            mistakeCount: 0,
            hintAssistedCount: 0,
            activeQuestionIds: new Set(),
            questionIds: new Set(),
            knowledgeLinks: new Set(),
            sampleStems: [],
            stemSet: new Set(),
          };
          clusterStats.set(clusterKey, cluster);
        }
        cluster.mistakeCount++;
        if (attempt.usedHint) cluster.hintAssistedCount++;
        cluster.questionIds.add(questionId);
        if (activeMistake) cluster.activeQuestionIds.add(questionId);
        for (const link of links) cluster.knowledgeLinks.add(link);
        if (
          q?.stem &&
          !cluster.stemSet.has(questionId) &&
          cluster.sampleStems.length < 3
        ) {
          cluster.stemSet.add(questionId);
          cluster.sampleStems.push(q.stem.slice(0, 120));
        }
      }
    }
  }

  const totalReasonOccurrences = Array.from(reasonStats.values()).reduce(
    (sum, item) => sum + item.count,
    0,
  );
  const mistakeReasons = Array.from(reasonStats.values())
    .sort(
      (a, b) => b.count - a.count || a.reason.localeCompare(b.reason, 'zh-CN'),
    )
    .map((item) => ({
      reason: item.reason,
      signalCategory: item.signalCategory,
      count: item.count,
      sharePercent: Math.round(
        (item.count / Math.max(1, totalReasonOccurrences)) * 100,
      ),
      questionIds: Array.from(item.questionIds),
      topSubjects: Array.from(item.subjectCounts.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([subj]) => subj),
    }));

  const weakKnowledgeLinks = Array.from(linkStats.values())
    .filter((entry) => entry.mistakeCount > 0)
    .sort(
      (a, b) =>
        b.mistakeCount - a.mistakeCount ||
        b.mistakeCount / Math.max(1, b.attemptCount) -
          a.mistakeCount / Math.max(1, a.attemptCount),
    )
    .slice(0, 15)
    .map((entry) => ({
      link: entry.link,
      mistakeCount: entry.mistakeCount,
      attemptCount: entry.attemptCount,
      errorRate: roundTo(
        entry.mistakeCount / Math.max(1, entry.attemptCount),
        3,
      ),
      topReasons: Array.from(entry.reasonCounts.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([r]) => r),
      questionIds: Array.from(entry.questionIds),
    }));

  const signalClusters = Array.from(clusterStats.values())
    .sort(
      (a, b) =>
        b.activeQuestionIds.size - a.activeQuestionIds.size ||
        b.mistakeCount - a.mistakeCount,
    )
    .slice(0, 12)
    .map((c) => ({
      id: c.id,
      subject: c.subject,
      deck: c.deck,
      reason: c.reason,
      signalCategory: c.signalCategory,
      mistakeCount: c.mistakeCount,
      activeMistakeQuestions: c.activeQuestionIds.size,
      hintAssistedCount: c.hintAssistedCount,
      knowledgeLinks: Array.from(c.knowledgeLinks).slice(0, 6),
      questionIds: Array.from(c.questionIds),
      sampleStems: c.sampleStems,
    }));

  const deckWeaknesses = Array.from(deckStats.values())
    .filter((d) => d.mistakeCount > 0 || d.activeMistakes > 0)
    .sort(
      (a, b) =>
        b.activeMistakes - a.activeMistakes || b.mistakeCount - a.mistakeCount,
    )
    .slice(0, 12)
    .map((d) => {
      const topReason =
        Array.from(d.reasonCounts.entries()).sort(
          (a, b) => b[1] - a[1],
        )[0]?.[0] || null;
      return {
        sourcePath: d.sourcePath,
        subject: d.subject,
        deck: d.deck,
        attemptCount: d.attemptCount,
        mistakeCount: d.mistakeCount,
        activeMistakes: d.activeMistakes,
        errorRate: roundTo(d.mistakeCount / Math.max(1, d.attemptCount), 3),
        topReason,
      };
    });

  return {
    source,
    isRealData: true,
    generatedAt: now.toISOString(),
    totalAttempts,
    totalMistakes,
    mistakeReasons,
    weakKnowledgeLinks,
    signalClusters,
    transferMetrics: {
      unfamiliarFirstAttempts,
      unfamiliarIndependentCorrect,
      unfamiliarTransferRate:
        unfamiliarFirstAttempts > 0
          ? roundTo(unfamiliarIndependentCorrect / unfamiliarFirstAttempts, 3)
          : null,
      variantFirstAttempts,
      variantIndependentCorrect,
      variantTransferRate:
        variantFirstAttempts > 0
          ? roundTo(variantIndependentCorrect / variantFirstAttempts, 3)
          : null,
      hintDependencyRate:
        totalAttempts > 0 ? roundTo(totalHintUsed / totalAttempts, 3) : null,
    },
    deckWeaknesses,
  };
}
