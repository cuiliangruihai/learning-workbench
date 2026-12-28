import type React from "react";
import type {
  DataSourceMode,
  FsrsRating,
  GradeResult,
  Outcome,
  PracticeSettings,
  PracticeStrategy,
  QuestionItem,
  QuestionType,
} from "../types";

export interface AdapterRenderProps<K extends QuestionType = QuestionType> {
  question: QuestionItem<K>;
  mode: PracticeStrategy;
  revealed: boolean;
  gradedOutcome: Outcome | null;
  gradeResult: GradeResult | null;
  draftText: string;
  draftSketch: string;
  settings: PracticeSettings;
  inkActive?: boolean;
  stemOnPaper?: boolean;
  source: DataSourceMode;
  antiPeekLocked?: boolean;
  onHasAttemptDraftChange?: (hasDraft: boolean) => void;
  onDraftTextChange: (text: string) => void;
  onDraftSketchChange: (url: string) => void;
  onReveal: () => void;
  onAutoGradeSubmit: (params: {
    gradeResult: GradeResult;
    userAnswer: string;
    fsrsRating?: FsrsRating;
  }) => void;
  onSelfGrade: (params: { outcome: Outcome; userAnswer?: string; fsrsRating?: FsrsRating }) => void;
  onOpenKnowledge: (title: string) => void;
}

export interface FrontendAdapterEntry<K extends QuestionType = QuestionType> {
  type: K;
  /** Primary question interaction rendered inside the stem/main card */
  MainRenderer: React.FC<AdapterRenderProps<K>>;
  /** Optional right-hand workspace pane (shown only when usesSplitLayout returns true) */
  WorkspaceRenderer?: React.FC<AdapterRenderProps<K>>;
  /** Whether the adapter renders the stem itself instead of SessionRunner */
  ownsStem?: (question: QuestionItem<K>) => boolean;
  /** Whether this specific question uses a two-column split workspace */
  usesSplitLayout?: (question: QuestionItem<K>) => boolean;
  /** Whether the adapter renders its own answer/rating reveal instead of the generic answer box */
  ownsAnswerBox?: (question: QuestionItem<K>) => boolean;
}
