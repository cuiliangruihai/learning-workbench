import type {
  InkBarrelAction,
  InkPaperTemplate,
  InkPenOnlyMode,
  InkPortraitRotation,
  InkSheetMode,
  InkStabilizerLevel,
  InkTabletOrientation,
} from "./ink";

/**
 * Four fundamental question types.
 * Spaced repetition / flashcard recall (FSRS) is an orthogonal practice strategy, not a question type.
 */
export type QuestionType = "choice" | "judge" | "fill" | "qa";

export type PracticeStrategy = "drill" | "fsrs";

export type MistakeReason =
  "概念混淆" | "切入点没想到" | "条件遗漏" | "计算或语法失误" | "步骤不严密" | "记忆模糊";

export const MISTAKE_REASONS: MistakeReason[] = [
  "概念混淆",
  "切入点没想到",
  "条件遗漏",
  "计算或语法失误",
  "步骤不严密",
  "记忆模糊",
];

export type Outcome = "correct" | "partial" | "wrong";
export type FsrsRating = 1 | 2 | 3 | 4;

export interface ChoiceOption {
  key: string;
  text: string;
}

export interface ClozeSlot {
  index: number;
  label: string;
  expected: string;
}

export interface TableFillCell {
  text?: string;
  blankId?: string;
  expected?: string;
  placeholder?: string;
}

export interface ChoicePayload {
  options: ChoiceOption[];
  multiSelect: boolean;
  correctKeys: string[];
}

export interface JudgePayload {
  correctValue: "对" | "错";
}

/**
 * Fill-in-the-blank internal layout variant (invisible to user taxonomy — always displayed as "填空题").
 */
export type FillPayload =
  | {
      variant: "inline";
      expectedBlanks: string[];
    }
  | {
      variant: "code";
      intro: string;
      language: string;
      codeTemplate: string;
      inlineMode?: boolean;
      slots: ClozeSlot[];
    }
  | {
      variant: "output";
      intro: string;
      language: string;
      code: string;
      expectedOutput: string;
    }
  | {
      variant: "table";
      caption?: string;
      headers: string[];
      rows: TableFillCell[][];
    };

export interface QaSubQuestion {
  id: string;
  prompt: string;
  answer: string;
}

/**
 * Open Q&A / derivation / coding / short-recall payload — always displayed as "问答题".
 */
export interface QaPayload {
  /** Compact recall mode (e.g. short concept or phonetic audio card) hides workspace by default */
  compact?: boolean;
  /** Default workspace mode when workspace is shown */
  preferredWorkspace?: "text" | "code" | "sketch";
  codeLanguage?: string;
  /** Optional multi-part sub-questions under one shared context */
  subQuestions?: QaSubQuestion[];
  /** Optional scoring/key checkpoints shown after revealing reference answer */
  checkpoints?: string[];
  /** Optional audio URLs (e.g. phonetics) */
  audioUrls?: string[];
  reversible?: boolean;
}

export type PayloadMap = {
  choice: ChoicePayload;
  judge: JudgePayload;
  fill: FillPayload;
  qa: QaPayload;
};

export interface GradeDetail {
  label: string;
  ok: boolean;
  expected?: string;
  actual?: string;
}

export interface GradeResult {
  outcome: Outcome;
  score: number;
  summary?: string;
  details?: GradeDetail[];
}

export interface QuestionItemBase<K extends QuestionType = QuestionType> {
  id: string;
  sourcePath: string;
  sourceTitle: string;
  subject: string;
  deck: string;
  section?: string;
  kind: K;
  payload: PayloadMap[K];
  sourceBadge?: string;
  stem: string;
  correctAnswer: string;
  explanation?: string;
  /** Optional concise opening approach / first-step cue for 思路快练 */
  approach?: string;
  hints: string[];
  referenceNote?: string;
  priorRecord?: string;
  knowledgeLinks: string[];
  /** Whether FSRS memory-card strategy is enabled by default for this item */
  defaultInFsrs: boolean;
  lineNo: number;
}

export type QuestionItem<K extends QuestionType = QuestionType> = K extends QuestionType
  ? QuestionItemBase<K>
  : never;

export interface AttemptRecord {
  id: string;
  timestamp: string;
  mode: PracticeStrategy;
  outcome: Outcome;
  userAnswer?: string;
  sketchDataUrl?: string;
  inkSnapshotId?: string;
  usedHint?: boolean;
  mistakeReasons?: MistakeReason[];
  note?: string;
  durationMs?: number;
}

export interface FsrsCardState {
  state: "new" | "learning" | "review" | "relearning";
  stability: number;
  difficulty: number;
  due: string;
  lastReview?: string;
  reps: number;
  lapses: number;
  enabled: boolean;
  enqueuedReason?: "default" | "mistake" | "manual";
}

export interface QuestionProgress {
  attempts: AttemptRecord[];
  draftText?: string;
  draftSketch?: string;
  starred?: boolean;
  mistakeActive?: boolean;
  fsrs?: FsrsCardState;
}

export interface SessionSummary {
  id: string;
  timestamp: string;
  mode: PracticeStrategy;
  label: string;
  total: number;
  correct: number;
  partial: number;
  wrong: number;
  durationMs: number;
}

export interface PracticeSettings {
  autoEnqueueMistakes: boolean;
  ratingMode: "two" | "four";
  showSourceBadge: boolean;
  handedness?: "right" | "left";
  penOnlyMode?: InkPenOnlyMode;
  barrelAction?: InkBarrelAction;
  defaultPaper?: InkPaperTemplate;
  inkStabilizer?: InkStabilizerLevel;
  inkSheetMode?: InkSheetMode;
  tabletPxPerMm?: number;
  tabletOrientation?: InkTabletOrientation;
  tabletPortraitRotation?: InkPortraitRotation;
  otdAutoLock?: boolean;
  otdOffsetY?: number;
  inkStemOnPaper?: boolean;
  splitRatio?: number;
  activeStudyDecks?: string[];
}

export type { OtdArea, OtdDisplay, OtdDisplayPhysical, OtdHostDisplay, OtdStatus } from "@/tablet";

export interface PracticeState {
  version: 1;
  updatedAt: string;
  progress: Record<string, QuestionProgress>;
  settings: PracticeSettings;
  sessions: SessionSummary[];
}

export interface DeckSummary {
  subject: string;
  deck: string;
  sourcePath: string;
  sourceTitle: string;
  total: number;
  byKind: Partial<Record<QuestionType, number>>;
  attempted: number;
  mistakes: number;
  dueFsrs: number;
  newFsrs: number;
}

export interface SubjectSummary {
  subject: string;
  total: number;
  attempted: number;
  mistakes: number;
  dueFsrs: number;
  newFsrs: number;
  decks: DeckSummary[];
}

export interface KnowledgeDoc {
  title: string;
  path: string;
  tags: string[];
  content: string;
}

export interface ServerInfo {
  vaultDir: string;
  host: string;
  port: number;
  lanUrls: string[];
  statePath: string;
}

export type DataSourceMode = "vault" | "mock";

export interface PracticeOverview {
  source: DataSourceMode;
  subjects: (Omit<SubjectSummary, "decks"> & { deckCount: number })[];
}

export interface BootstrapPayload {
  source: DataSourceMode;
  questionsVersion?: string;
  questions: QuestionItem[];
  subjects: SubjectSummary[];
  state: PracticeState;
  server: ServerInfo;
}

export interface CreateQuestionInput {
  subject: string;
  deck: string;
  kind: QuestionType;
  stem: string;
  options?: ChoiceOption[];
  correctAnswer: string;
  explanation?: string;
  hint?: string;
  knowledgeLinks?: string[];
  addToFsrs?: boolean;
}

export type RoadmapStatus = "pending" | "active" | "stuck" | "passed" | "skipped";
export type RoadmapClusterTone = "amber" | "green" | "blue" | "coral" | "slate";
export type RoadmapEdgeType = "prerequisite" | "equivalence";

export interface RoadmapClusterGuideStep {
  label: string;
  hint: string;
  passedLabel?: string;
  milestoneId?: string;
}

export interface RoadmapClusterGuide {
  start: string;
  end: string;
  intro?: string;
  summary?: string;
  steps: RoadmapClusterGuideStep[];
}

export interface RoadmapCluster {
  id: string;
  title: string;
  tone: RoadmapClusterTone;
  guide?: RoadmapClusterGuide;
}

export interface RoadmapEdge {
  from: string;
  to: string;
  type: RoadmapEdgeType;
}

export interface RoadmapMilestone {
  id: string;
  clusterId?: string;
  title: string;
  question: string;
  passCriteria: string;
  status: RoadmapStatus;
  dependsOn: string[];
  sources: string[];
  decks: string[];
  knowledgeLinks: string[];
  material: string;
  note: string;
}

export interface LearningRoadmap {
  id: string;
  title: string;
  goal: string;
  skip: string[];
  sources: string[];
  clusters?: RoadmapCluster[];
  milestones: RoadmapMilestone[];
  edges?: RoadmapEdge[];
  updatedAt: string;
}

export interface RoadmapMilestoneInput {
  id?: string;
  clusterId?: string;
  title: string;
  question?: string;
  passCriteria?: string;
  status?: RoadmapStatus;
  dependsOn?: string[];
  sources?: string[];
  decks?: string[];
  knowledgeLinks?: string[];
  material?: string;
  note?: string;
}

export interface PracticeOcrResult {
  text: string;
  latex?: string;
  rawText: string;
  candidates: string[];
  confidence: number;
  latencyMs: number;
  engine: string;
  mode: "english" | "math" | "multilingual";
}

export interface PracticeSearchHit {
  id: string;
  sourcePath: string;
  subject: string;
  deck: string;
  kind: QuestionType;
  stem: string;
  knowledgeLinks: string[];
  attempted: boolean;
  mistakeActive: boolean;
  starred: boolean;
  dueFsrs: boolean;
  rank: number;
}

export interface PracticeSearchResult {
  source: DataSourceMode;
  query: string;
  items: PracticeSearchHit[];
  total: number;
  limit: number;
  offset: number;
  nextOffset: number | null;
}

export interface RoadmapInput {
  id?: string;
  title: string;
  goal?: string;
  skip?: string[];
  sources?: string[];
  clusters?: RoadmapCluster[];
  nodes?: RoadmapMilestoneInput[];
  milestones: RoadmapMilestoneInput[];
  edges?: RoadmapEdge[];
}
