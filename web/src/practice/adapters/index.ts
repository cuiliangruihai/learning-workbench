import { shouldDefaultSplitInk } from "../math/domain";
import type { QuestionItem, QuestionType } from "../types";
import { ChoiceRenderer, JudgeRenderer } from "./ChoiceJudgeRenderers";
import { FillRenderer } from "./FillRenderer";
import { QaMainRenderer, QaWorkspaceRenderer } from "./QaRenderer";
import type { FrontendAdapterEntry } from "./types";

/**
 * 4 Fundamental Question Type Renderers:
 * choice (选择题), judge (判断题), fill (填空题), qa (问答题).
 */
export const FRONTEND_ADAPTERS: {
  [K in QuestionType]: FrontendAdapterEntry<K>;
} = {
  choice: {
    type: "choice",
    MainRenderer: ChoiceRenderer,
  },
  judge: {
    type: "judge",
    MainRenderer: JudgeRenderer,
  },
  fill: {
    type: "fill",
    MainRenderer: FillRenderer,
    ownsStem: (q) => q.payload.variant !== "table",
  },
  qa: {
    type: "qa",
    MainRenderer: QaMainRenderer,
    WorkspaceRenderer: QaWorkspaceRenderer,
    ownsStem: (q) => Boolean(q.payload.compact) || Boolean(q.payload.subQuestions?.length),
    usesSplitLayout: (q) => !q.payload.compact,
    ownsAnswerBox: (q) => Boolean(q.payload.compact) || Boolean(q.payload.subQuestions?.length),
  },
};

export function getFrontendAdapter<K extends QuestionType>(kind: K): FrontendAdapterEntry<K> {
  return FRONTEND_ADAPTERS[kind] || (FRONTEND_ADAPTERS.qa as unknown as FrontendAdapterEntry<K>);
}

export function questionUsesSplitLayout(question: QuestionItem): boolean {
  if (shouldDefaultSplitInk(question)) return true;
  if (question.kind === "qa") {
    return Boolean(FRONTEND_ADAPTERS.qa.usesSplitLayout?.(question));
  }
  return false;
}
