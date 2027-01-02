import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Check, ChevronDown, X } from "lucide-react";
import { serviceOrigin } from "@/contracts/serviceOrigin";
import type { ChoiceOption, DataSourceMode, QuestionType } from "../types";
import "./ProposalInbox.css";

export interface DraftQuestion {
  id: string;
  kind: QuestionType;
  stem: string;
  options?: ChoiceOption[];
  correctAnswer: string;
  explanation?: string;
  hint?: string;
  approach?: string;
  knowledgeLinks?: string[];
  role?: "diagnostic" | "signal" | "counterexample" | "transfer";
  recommendedStrategy?: "fsrs" | "once";
}

export interface StagedProposal {
  id: string;
  source: DataSourceMode;
  kind: "learning_unit" | "questions" | "strategy";
  status: "pending" | "approved" | "rejected";
  title: string;
  subject?: string;
  deck?: string;
  mentalModel?: string;
  triggerSignals?: string[];
  preconditions?: string[];
  counterexamples?: string[];
  recommendedStrategy?: "fsrs" | "once" | "skip";
  hypothesis?: string;
  rationale?: string;
  targetQuestionId?: string;
  questionId?: string;
  suggestedRetention?: number;
  sourceRef?: string;
  confidence: "high" | "medium" | "low";
  draftQuestions: DraftQuestion[];
  authorAgent?: string;
  createdAt: string;
  updatedAt: string;
  reviewedAt?: string;
  rejectReason?: string;
  committedResult?: {
    createdCount: number;
    sourcePaths: string[];
    selectedQuestionIds?: string[];
    strategyApplied?: boolean;
  };
}

export interface StudyContextBeaconPayload {
  source?: DataSourceMode;
  view?: "home" | "practice" | "english" | "insights" | "books" | "editor" | "illustration";
  questionId?: string | null;
  phase?: "answering" | "reviewing" | "approach_drill" | "idle";
  book?: {
    title: string;
    bookKey?: string;
    page?: number;
    totalPages?: number;
    selectedText?: string;
  } | null;
}

export interface ProposalCommitResult {
  proposal: StagedProposal;
  committed: {
    createdCount: number;
    sourcePaths: string[];
    selectedQuestionIds?: string[];
    strategyApplied?: boolean;
  };
}

export interface ProposalInboxProps {
  source: DataSourceMode;
  proposals?: StagedProposal[];
  refreshKey?: number;
  onCommitted?: (result: ProposalCommitResult) => void;
  onApprove?: (
    id: string,
    edits: {
      selectedQuestionIds?: string[];
      recommendedStrategy?: "fsrs" | "once" | "skip";
    },
  ) => Promise<void>;
  onReject?: (id: string, reason?: string) => Promise<void>;
}

const KIND_LABELS: Record<StagedProposal["kind"], string> = {
  learning_unit: "学习单元",
  questions: "变式草稿",
  strategy: "策略调整",
};

const QUESTION_KIND_LABELS: Record<QuestionType, string> = {
  choice: "选择",
  judge: "判断",
  fill: "填空",
  qa: "问答",
};

const ROLE_LABELS: Record<NonNullable<DraftQuestion["role"]>, string> = {
  diagnostic: "诊断",
  signal: "信号",
  counterexample: "反例",
  transfer: "迁移",
};

const CONFIDENCE_LABELS: Record<StagedProposal["confidence"], string> = {
  high: "高",
  medium: "中",
  low: "低",
};

export async function postStudyContext(payload: StudyContextBeaconPayload): Promise<void> {
  try {
    await fetch(`${serviceOrigin}/api/practice/study-context`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch {
    // Best-effort beacon: never interrupt active study on offline/network errors.
  }
}

export const ProposalInbox: React.FC<ProposalInboxProps> = ({
  source,
  proposals: controlledProposals,
  refreshKey = 0,
  onCommitted,
  onApprove,
  onReject,
}) => {
  const [fetched, setFetched] = useState<StagedProposal[]>([]);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [selectedByProposal, setSelectedByProposal] = useState<
    Record<string, Record<string, boolean>>
  >({});
  const [strategyByProposal, setStrategyByProposal] = useState<
    Record<string, "fsrs" | "once" | "skip">
  >({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadPending = useCallback(async () => {
    if (controlledProposals !== undefined) return;
    try {
      const params = new URLSearchParams({ source, status: "pending" });
      const res = await fetch(`${serviceOrigin}/api/practice/proposals?${params.toString()}`);
      if (!res.ok) {
        setFetched([]);
        return;
      }
      const data = (await res.json()) as { items?: StagedProposal[] };
      setFetched(Array.isArray(data.items) ? data.items : []);
    } catch {
      setFetched([]);
    }
  }, [controlledProposals, source]);

  useEffect(() => {
    void loadPending();
  }, [loadPending, refreshKey]);

  const pendingProposals = useMemo(() => {
    const raw = controlledProposals ?? fetched;
    return raw.filter((item) => item.status === "pending");
  }, [controlledProposals, fetched]);

  if (pendingProposals.length === 0) return null;

  const isQuestionChecked = (proposal: StagedProposal, questionId: string): boolean => {
    const map = selectedByProposal[proposal.id];
    if (!map || !(questionId in map)) return true;
    return map[questionId];
  };

  const toggleQuestion = (proposalId: string, questionId: string) => {
    setSelectedByProposal((prev) => {
      const cur = prev[proposalId] ?? {};
      const nextVal = questionId in cur ? !cur[questionId] : false;
      return { ...prev, [proposalId]: { ...cur, [questionId]: nextVal } };
    });
  };

  const getStrategy = (proposal: StagedProposal): "fsrs" | "once" | "skip" =>
    strategyByProposal[proposal.id] ?? proposal.recommendedStrategy ?? "once";

  const handleApprove = async (proposal: StagedProposal) => {
    setErrorMsg(null);
    const selectedQuestionIds = proposal.draftQuestions
      .filter((q) => isQuestionChecked(proposal, q.id))
      .map((q) => q.id);
    if (
      proposal.kind === "questions" &&
      proposal.draftQuestions.length > 0 &&
      selectedQuestionIds.length === 0
    ) {
      setErrorMsg("请至少保留一道题目。");
      return;
    }
    const recommendedStrategy = getStrategy(proposal);
    setBusyId(proposal.id);
    try {
      if (onApprove) {
        await onApprove(proposal.id, { selectedQuestionIds, recommendedStrategy });
      } else {
        const res = await fetch(
          `${serviceOrigin}/api/practice/proposals/approve?source=${encodeURIComponent(source)}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              id: proposal.id,
              selectedQuestionIds,
              recommendedStrategy,
            }),
          },
        );
        const data = (await res.json().catch(() => ({}))) as Partial<ProposalCommitResult> & {
          error?: string;
        };
        if (!res.ok) {
          throw new Error(data.error || "采纳失败，请重试。");
        }
        setFetched((prev) => prev.filter((item) => item.id !== proposal.id));
        if (data.proposal && data.committed) {
          onCommitted?.({ proposal: data.proposal, committed: data.committed });
        }
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "采纳失败，请重试。");
    } finally {
      setBusyId(null);
    }
  };

  const handleReject = async (proposal: StagedProposal) => {
    setErrorMsg(null);
    setBusyId(proposal.id);
    try {
      if (onReject) {
        await onReject(proposal.id);
      } else {
        const res = await fetch(
          `${serviceOrigin}/api/practice/proposals/reject?source=${encodeURIComponent(source)}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id: proposal.id }),
          },
        );
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        if (!res.ok) {
          throw new Error(data.error || "忽略失败，请重试。");
        }
        setFetched((prev) => prev.filter((item) => item.id !== proposal.id));
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "忽略失败，请重试。");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="pw-proposal-inbox" aria-label="待审提案" data-testid="proposal-inbox">
      <header className="pw-proposal-inbox-head">
        <h2>待审提案</h2>
        <span className="pw-proposal-count" data-testid="proposal-pending-count">
          {pendingProposals.length}
        </span>
      </header>

      {errorMsg ? (
        <p className="pw-proposal-error" role="alert">
          {errorMsg}
        </p>
      ) : null}

      <div className="pw-proposal-list">
        {pendingProposals.map((proposal, index) => {
          const isExpanded = proposal.id in expandedIds ? expandedIds[proposal.id] : index === 0;
          const selectedCount = proposal.draftQuestions.filter((q) =>
            isQuestionChecked(proposal, q.id),
          ).length;
          const currentStrategy = getStrategy(proposal);
          const isBusy = busyId === proposal.id;
          const approveLabel =
            proposal.kind === "strategy"
              ? "应用策略"
              : proposal.draftQuestions.length > 0
                ? `采纳 ${selectedCount} 题`
                : "确认采纳";

          return (
            <article
              key={proposal.id}
              className="pw-proposal-item"
              data-testid={`proposal-item-${proposal.id}`}
            >
              <button
                type="button"
                className="pw-proposal-toggle"
                aria-expanded={isExpanded}
                onClick={() => setExpandedIds((prev) => ({ ...prev, [proposal.id]: !isExpanded }))}
              >
                <span className="pw-proposal-title-row">
                  <span className="pw-proposal-kind">{KIND_LABELS[proposal.kind]}</span>
                  <strong className="pw-proposal-title">{proposal.title}</strong>
                </span>
                <span className="pw-proposal-meta">
                  {proposal.subject ? <span>{proposal.subject}</span> : null}
                  {proposal.deck ? <span>{proposal.deck}</span> : null}
                  {proposal.draftQuestions.length > 0 ? (
                    <span>{proposal.draftQuestions.length} 题</span>
                  ) : null}
                  <span>可信度 {CONFIDENCE_LABELS[proposal.confidence]}</span>
                  <ChevronDown
                    size={15}
                    aria-hidden="true"
                    className={isExpanded ? "is-open" : undefined}
                  />
                </span>
              </button>

              {isExpanded ? (
                <div className="pw-proposal-body">
                  {proposal.mentalModel ? (
                    <div className="pw-proposal-field">
                      <span className="pw-proposal-field-label">心智模型</span>
                      <p>{proposal.mentalModel}</p>
                    </div>
                  ) : null}

                  {proposal.hypothesis ? (
                    <div className="pw-proposal-field">
                      <span className="pw-proposal-field-label">调整依据</span>
                      <p>{proposal.hypothesis}</p>
                    </div>
                  ) : null}

                  {proposal.rationale ? (
                    <div className="pw-proposal-field">
                      <span className="pw-proposal-field-label">针对卡点</span>
                      <p>{proposal.rationale}</p>
                    </div>
                  ) : null}

                  {proposal.triggerSignals?.length ? (
                    <div className="pw-proposal-field">
                      <span className="pw-proposal-field-label">触发信号</span>
                      <ul>
                        {proposal.triggerSignals.map((sig, i) => (
                          <li key={i}>{sig}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}

                  {proposal.preconditions?.length ? (
                    <div className="pw-proposal-field">
                      <span className="pw-proposal-field-label">成立前提</span>
                      <ul>
                        {proposal.preconditions.map((pre, i) => (
                          <li key={i}>{pre}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}

                  {proposal.counterexamples?.length ? (
                    <div className="pw-proposal-field">
                      <span className="pw-proposal-field-label">反例与边界</span>
                      <ul>
                        {proposal.counterexamples.map((ce, i) => (
                          <li key={i}>{ce}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}

                  {proposal.draftQuestions.length > 0 ? (
                    <div className="pw-proposal-field">
                      <span className="pw-proposal-field-label">草稿题</span>
                      <div className="pw-proposal-questions">
                        {proposal.draftQuestions.map((q) => {
                          const checked = isQuestionChecked(proposal, q.id);
                          return (
                            <label key={q.id} className="pw-proposal-q-row">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleQuestion(proposal.id, q.id)}
                              />
                              <span className="pw-proposal-q-content">
                                <span className="pw-proposal-q-tags">
                                  <span>{QUESTION_KIND_LABELS[q.kind]}</span>
                                  {q.role ? <span>{ROLE_LABELS[q.role]}</span> : null}
                                </span>
                                <span className="pw-proposal-q-stem">{q.stem}</span>
                                <span className="pw-proposal-q-answer">答：{q.correctAnswer}</span>
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  ) : null}

                  {proposal.sourceRef ? (
                    <p className="pw-proposal-source">来源：{proposal.sourceRef}</p>
                  ) : null}

                  <div className="pw-proposal-actions">
                    <div className="pw-proposal-strategy" role="group" aria-label="练习策略">
                      {(["once", "fsrs"] as const).map((opt) => (
                        <button
                          key={opt}
                          type="button"
                          className="pw-proposal-strat-btn"
                          aria-pressed={currentStrategy === opt}
                          onClick={() =>
                            setStrategyByProposal((prev) => ({ ...prev, [proposal.id]: opt }))
                          }
                        >
                          {opt === "fsrs" ? "FSRS" : "只练一次"}
                        </button>
                      ))}
                    </div>

                    <div className="pw-proposal-btns">
                      <button
                        type="button"
                        className="pw-proposal-reject-btn"
                        disabled={isBusy}
                        onClick={() => void handleReject(proposal)}
                      >
                        <X size={14} aria-hidden="true" />
                        <span>忽略</span>
                      </button>
                      <button
                        type="button"
                        className="pw-proposal-approve-btn"
                        disabled={
                          isBusy ||
                          (proposal.kind === "questions" &&
                            proposal.draftQuestions.length > 0 &&
                            selectedCount === 0)
                        }
                        onClick={() => void handleApprove(proposal)}
                      >
                        <Check size={14} aria-hidden="true" />
                        <span>{approveLabel}</span>
                      </button>
                    </div>
                  </div>
                </div>
              ) : null}
            </article>
          );
        })}
      </div>
    </section>
  );
};
