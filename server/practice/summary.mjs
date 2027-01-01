import { isFsrsDue, isFsrsNew } from './fsrs.mjs';

function emptyCounts() {
  return { total: 0, attempted: 0, mistakes: 0, dueFsrs: 0, newFsrs: 0 };
}

export function buildSubjectSummaries(questions, state, now = new Date()) {
  const groups = new Map();
  const nowMs = now.getTime();

  for (const q of questions) {
    let group = groups.get(q.subject);
    if (!group) {
      group = {
        summary: { subject: q.subject, ...emptyCounts(), decks: [] },
        decksByPath: new Map(),
      };
      groups.set(q.subject, group);
    }

    const { summary, decksByPath } = group;
    let deck = decksByPath.get(q.sourcePath);
    if (!deck) {
      deck = {
        subject: q.subject,
        deck: q.deck,
        sourcePath: q.sourcePath,
        sourceTitle: q.sourceTitle,
        ...emptyCounts(),
        byKind: {},
      };
      decksByPath.set(q.sourcePath, deck);
      summary.decks.push(deck);
    }

    const progress = Object.hasOwn(state.progress, q.id)
      ? state.progress[q.id]
      : undefined;
    const due = isFsrsDue(progress?.fsrs, nowMs);
    const isNew = isFsrsNew(progress?.fsrs, q.defaultInFsrs);
    deck.byKind[q.kind] = (deck.byKind[q.kind] || 0) + 1;
    for (const counts of [summary, deck]) {
      counts.total++;
      if (progress?.attempts?.length > 0) counts.attempted++;
      if (progress?.mistakeActive) counts.mistakes++;
      if (due) counts.dueFsrs++;
      if (isNew) counts.newFsrs++;
    }
  }

  return Array.from(groups.values(), (group) => group.summary).sort(
    (a, b) => b.total - a.total || a.subject.localeCompare(b.subject, 'zh-CN'),
  );
}
