import type { QuestionItem } from "./types";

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
