import type { QuestionItem, QuestionProgress, QuestionType } from "./types";

export type ScopeFilter = "all" | "unattempted" | "mistakes" | "starred";

// Take one item from each group before taking a second. A short session should
// still reach subjects stored near the end of a large Markdown library.
export function createInterleavedQueue(by: "subject" | "kind", limit: number) {
  const counts = new Map<string, number>();
  const rounds: QuestionItem[][] = [];
  return {
    add(question: QuestionItem) {
      // Once the first round fills the session, later groups cannot displace it.
      if (counts.size >= limit) return;
      const key = question[by];
      const index = counts.get(key) ?? 0;
      if (index >= limit) return;
      (rounds[index] ??= []).push(question);
      counts.set(key, index + 1);
    },
    items() {
      const queue: QuestionItem[] = [];
      for (const round of rounds) {
        for (const question of round) {
          queue.push(question);
          if (queue.length === limit) return queue;
        }
      }
      return queue;
    },
  };
}

export function interleaveQuestions(questions: QuestionItem[], by: "subject" | "kind") {
  const queue = createInterleavedQueue(by, questions.length);
  for (const question of questions) queue.add(question);
  return queue.items();
}

export function selectDrill(
  questions: QuestionItem[],
  progress: Record<string, QuestionProgress>,
  subject: string,
  scope: ScopeFilter,
  kind: QuestionType | "all",
) {
  const counts: Record<QuestionType, number> = { choice: 0, judge: 0, fill: 0, qa: 0 };
  const matches: QuestionItem[] = [];
  const decks = new Map<string, QuestionItem[]>();
  for (const question of questions) {
    if (subject && question.subject !== subject) continue;
    const record = progress[question.id];
    if (scope === "unattempted" && record?.attempts?.length) continue;
    if (scope === "mistakes" && !record?.mistakeActive) continue;
    if (scope === "starred" && !record?.starred) continue;
    counts[question.kind]++;
    if (kind !== "all" && question.kind !== kind) continue;
    matches.push(question);
    const deck = decks.get(question.sourcePath);
    if (deck) deck.push(question);
    else decks.set(question.sourcePath, [question]);
  }
  return { counts, matches, decks: Array.from(decks.values()) };
}
