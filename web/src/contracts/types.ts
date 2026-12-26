// Minimal v1 contracts mirroring crates/mw-core/src/lib.rs & src-tauri/src/state.rs (camelCase serde)

export interface FileStat {
  path: string;
  name: string;
  folder: string;
  ext: string;
  size: number;
  ctimeMs: number;
  mtimeMs: number;
  isDir: boolean;
}

export interface HeadingEntry {
  level: number;
  text: string;
  line: number;
  slug: string;
}

export interface WikiLinkRef {
  raw: string;
  target: string;
  heading: string | null;
  alias: string | null;
  isEmbed: boolean;
  line: number;
}

export interface NoteRecord {
  path: string;
  title: string;
  folder: string;
  ext: string;
  size: number;
  ctimeMs: number;
  mtimeMs: number;
  tags: string[];
  humanReviewed: boolean | null;
  aliases: string[];
  cssclasses: string[];
  properties: Record<string, unknown>;
  headings: HeadingEntry[];
  links: WikiLinkRef[];
  backlinksCount: number;
  wordCount: number;
  isDraft: boolean;
  draftMissing: string[];
  snippet: string;
}

export interface NoteDocument {
  path: string;
  content: string;
  mtimeMs: number;
  size: number;
  meta: NoteRecord;
}

export interface SearchQuery {
  text: string;
  properties?: string[];
  folderScope?: string | null;
  limit?: number;
  sortBy?: "relevance" | "recent" | "mtime" | "name";
}

export interface SearchHit {
  path: string;
  title: string;
  folder: string;
  score: number;
  snippet: string;
  tags: string[];
  humanReviewed: boolean | null;
  mtimeMs: number;
  ctimeMs: number;
  isDraft: boolean;
  matchedProperties: string[];
}

export interface VaultStats {
  vaultRoot: string;
  totalFiles: number;
  markdownFiles: number;
  knowledgeFiles: number;
  reviewedKnowledgeFiles: number;
  checkFiles: number;
  whatIOwnFiles: number;
  bookFiles: number;
  indexDurationMs: number;
}

export interface FolderEntry {
  path: string;
  name: string;
  isDir: boolean;
  ext: string;
  mtimeMs: number;
  humanReviewed: boolean | null;
  tags: string[];
  childCount: number | null;
}

export interface BacklinkEntry {
  path: string;
  title: string;
  line: number;
  snippet: string;
}

export interface VaultChangeEvent {
  kind: "created" | "modified" | "deleted" | "renamed";
  path: string;
  oldPath: string | null;
  internal: boolean;
  timestampMs: number;
}

export type SplitRatioPreset = 0.5 | 0.6 | 0.4;

export type OpenTargetMode = "active" | "tab" | "split-left" | "split-right" | "new-window";

// Flashcards / Knowledge Cards (mirrors crates/mw-core & crates/mw-learn)
export type ReviewRating = 1 | 2 | 3 | 4;
export type FlashcardRatingMode = "again-good" | "hard-easy" | "four-button";

export interface Fsrs7ScheduleSnapshot {
  cardId: string;
  dueAtMs: number;
  dueIso: string;
  scheduledDays: number;
  stability: number;
  stabilityFast: number;
  difficulty: number;
  state: 0 | 1 | 2 | 3;
  reps: number;
  lapses: number;
  learningStep: number;
  lastReviewAtMs: number | null;
  lastReviewIso: string | null;
  retrievability: number | null;
  algorithm: "fsrs7" | "fsrs6" | "sm2";
}

export interface ParsedFlashcard {
  id: string;
  notePath: string;
  blockId: string | null;
  cardIndexInQuestion: number;
  deckPath: string;
  cardType: "single" | "single-reversed" | "multi" | "multi-reversed" | "cloze";
  context: string;
  front: string;
  back: string;
  startLine: number;
  endLine: number;
  separatorLine: number;
  audioEmbeds: string[];
  knowledgeLinks: string[];
  schedule: Fsrs7ScheduleSnapshot | null;
  status: "new" | "due" | "learning" | "scheduled";
}

export interface DeckSummary {
  path: string;
  name: string;
  depth: number;
  dueCount: number;
  newCount: number;
  learningCount: number;
  totalCount: number;
  children: DeckSummary[];
}

export interface ReviewSessionSettings {
  ratingMode: FlashcardRatingMode;
  showIntervals: boolean;
  autoPlayAudio: boolean;
  desiredRetention: number;
  maximumInterval: number;
}

export interface ReviewQueueResponse {
  deckPath: string;
  cram: boolean;
  dueCount: number;
  newCount: number;
  learningCount: number;
  cards: ParsedFlashcard[];
  settings: ReviewSessionSettings;
}

export interface RateCardInput {
  notePath: string;
  cardId: string;
  blockId: string | null;
  cardIndexInQuestion: number;
  startLine: number;
  endLine: number;
  rating: ReviewRating;
  nowMs?: number | null;
  cram?: boolean;
}

export interface RateCardResult {
  cardId: string;
  blockId: string;
  notePath: string;
  schedule: Fsrs7ScheduleSnapshot;
  nextIntervalLabel: string;
  wroteBlockId: boolean;
  canUndo: boolean;
}

export interface HintStep {
  id: string;
  level: number;
  title: string;
  body: string;
  revealedAtMs?: number | null;
}

export interface RetryEntry {
  id: string;
  timestampMs: number;
  attemptText: string;
  usedHints: boolean;
  passed: boolean;
  reflection: string | null;
}

export interface LearningAttemptRecord {
  id: string;
  sourcePath: string;
  cardId: string | null;
  knowledgePaths: string[];
  problemPrompt: string;
  stuckStep: string | null;
  sourcePage: number | null;
  sourceLine: number | null;
  originalAttempt: string;
  hints: HintStep[];
  correction: string | null;
  independentPass: boolean;
  retryDueDate: string | null;
  retryHistory: RetryEntry[];
  createdAtMs: number;
  updatedAtMs: number;
}

export interface CreateAttemptInput {
  sourcePath: string;
  cardId?: string | null;
  knowledgePaths?: string[];
  problemPrompt: string;
  stuckStep?: string | null;
  sourcePage?: number | null;
  sourceLine?: number | null;
  originalAttempt: string;
  hints?: HintStep[];
  correction?: string | null;
  independentPass?: boolean;
  retryDueDate?: string | null;
}
