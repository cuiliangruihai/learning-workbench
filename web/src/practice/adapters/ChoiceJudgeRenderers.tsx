import React, { useEffect, useId, useRef, useState } from "react";
import { Ban, Check, X } from "lucide-react";
import { RichText } from "../components/RichText";
import { gradeChoice, gradeJudge } from "../grading";
import { choiceShortcut, useAnswerShortcut } from "../shortcuts";
import type { AdapterRenderProps } from "./types";

/** 1. 选择题交互（支持单选/多选、A-D 快捷键、无画板时 1-4 快捷键、右键或按钮划掉排除项） */
export const ChoiceRenderer: React.FC<AdapterRenderProps<"choice">> = ({
  question,
  gradedOutcome,
  inkActive = false,
  stemOnPaper = false,
  onHasAttemptDraftChange,
  onAutoGradeSubmit,
  onOpenKnowledge,
}) => {
  const { options, multiSelect, correctKeys } = question.payload;
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [eliminated, setEliminated] = useState<Record<string, boolean>>({});
  const [submitError, setSubmitError] = useState("");
  const firstChoiceRef = useRef<HTMLButtonElement | null>(null);
  const errorId = useId();

  useEffect(() => {
    setSelectedKeys([]);
    setEliminated({});
    setSubmitError("");
  }, [question.id]);

  useEffect(() => {
    onHasAttemptDraftChange?.(selectedKeys.length > 0 || Object.values(eliminated).some(Boolean));
  }, [selectedKeys, eliminated, onHasAttemptDraftChange]);

  function submitKeys(keys: string[]) {
    if (gradedOutcome) return;
    if (keys.length === 0) {
      setSubmitError("至少选择一个选项后再核对。");
      firstChoiceRef.current?.focus();
      return;
    }
    setSubmitError("");
    setSelectedKeys(keys);
    onAutoGradeSubmit({
      gradeResult: gradeChoice(question.payload, keys),
      userAnswer: keys.join(""),
    });
  }

  function toggleEliminate(key: string) {
    if (gradedOutcome) return;
    if (!eliminated[key]) setSelectedKeys((prev) => prev.filter((k) => k !== key));
    setEliminated((prev) => ({ ...prev, [key]: !prev[key] }));
  }

  function pickOption(key: string) {
    if (gradedOutcome) return;
    if (eliminated[key]) {
      setEliminated((prev) => ({ ...prev, [key]: false }));
    }
    if (submitError) setSubmitError("");
    if (!multiSelect) {
      submitKeys([key]);
      return;
    }
    setSelectedKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key].sort(),
    );
  }

  useAnswerShortcut((event) => {
    if (gradedOutcome) return;
    if (multiSelect && event.key === "Enter" && selectedKeys.length > 0) {
      event.preventDefault();
      submitKeys(selectedKeys);
      return;
    }
    const picked = choiceShortcut(event.key, options, inkActive);
    if (!picked) return;
    event.preventDefault();
    pickOption(picked);
  });

  const choices = options.map(({ key, text }, idx) => {
    const selected = selectedKeys.includes(key);
    const correct = correctKeys.includes(key);
    const excluded = Boolean(eliminated[key]);
    const className = [
      stemOnPaper ? "pw-choice-pad-item" : "pw-choice-row",
      !gradedOutcome && selected ? "is-selected" : "",
      !gradedOutcome && excluded ? "is-eliminated" : "",
      gradedOutcome && correct ? "is-correct" : "",
      gradedOutcome && selected && !correct ? "is-wrong" : "",
    ]
      .filter(Boolean)
      .join(" ");

    return (
      <div
        key={key}
        className={className}
        onContextMenu={(event) => {
          if (gradedOutcome) return;
          event.preventDefault();
          toggleEliminate(key);
        }}
      >
        <button
          ref={idx === 0 ? firstChoiceRef : undefined}
          type="button"
          className={stemOnPaper ? "pw-choice-pad-btn" : "pw-choice-btn-inner"}
          disabled={Boolean(gradedOutcome)}
          onClick={() => pickOption(key)}
          aria-label={stemOnPaper ? `选项 ${key}` : undefined}
          aria-pressed={selected}
          aria-describedby={multiSelect && submitError ? errorId : undefined}
        >
          <span className="pw-keycap">{key}</span>
          {!stemOnPaper ? (
            <span className="pw-choice-text">
              <RichText text={text} onWikiClick={onOpenKnowledge} />
            </span>
          ) : null}
        </button>
        {!gradedOutcome ? (
          <button
            type="button"
            className={`${stemOnPaper ? "pw-choice-pad-elim" : "pw-elim-btn"} ${excluded ? "is-active" : ""}`}
            aria-pressed={excluded}
            onClick={() => toggleEliminate(key)}
            title={excluded ? "恢复选项" : "排除选项"}
            aria-label={excluded ? `恢复选项 ${key}` : `排除选项 ${key}`}
          >
            <Ban size={stemOnPaper ? 12 : 14} aria-hidden="true" />
          </button>
        ) : null}
      </div>
    );
  });

  return (
    <div className={`pw-choice-list ${stemOnPaper ? "is-compact-pad" : ""}`}>
      {stemOnPaper ? (
        <div className="pw-choice-pad" role="group" aria-label="选择答案">
          {choices}
        </div>
      ) : (
        choices
      )}

      {multiSelect && !gradedOutcome ? (
        <div className="pw-submit-stack">
          <p
            id={errorId}
            className={`wb-field-feedback${submitError ? " is-error" : ""}`}
            role={submitError ? "alert" : undefined}
          >
            {submitError}
          </p>
          <div className="pw-btn-row">
            <button
              type="button"
              className="pw-btn pw-btn-primary"
              onClick={() => submitKeys(selectedKeys)}
            >
              <Check size={15} aria-hidden="true" />
              <span>
                {selectedKeys.length > 0 ? `核对答案（已选 ${selectedKeys.join("")}）` : "核对答案"}
              </span>
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
};

/** 2. 判断题交互（支持无画板时 T/F 或 1/2 快捷键 + 可选一句话判错依据） */
export const JudgeRenderer: React.FC<AdapterRenderProps<"judge">> = ({
  question,
  gradedOutcome,
  inkActive = false,
  onHasAttemptDraftChange,
  onAutoGradeSubmit,
}) => {
  const { correctValue } = question.payload;
  const [picked, setPicked] = useState<"对" | "错" | null>(null);
  const [reasonNote, setReasonNote] = useState("");

  useEffect(() => {
    setPicked(null);
    setReasonNote("");
  }, [question.id]);

  useEffect(() => {
    onHasAttemptDraftChange?.(Boolean(picked) || reasonNote.trim().length > 0);
  }, [picked, reasonNote, onHasAttemptDraftChange]);

  function submitJudge(val: "对" | "错") {
    if (gradedOutcome) return;
    setPicked(val);
    const cleanReason = reasonNote.trim();
    onAutoGradeSubmit({
      gradeResult: gradeJudge(question.payload, val),
      userAnswer: cleanReason ? `${val}（${cleanReason}）` : val,
    });
  }

  useAnswerShortcut((event) => {
    if (gradedOutcome) return;
    const key = event.key.toLowerCase();
    if (key === "t" || (!inkActive && key === "1")) {
      event.preventDefault();
      submitJudge("对");
    } else if (!inkActive && (key === "f" || key === "2")) {
      event.preventDefault();
      submitJudge("错");
    }
  });

  return (
    <div className="pw-judge-wrap">
      {!gradedOutcome ? (
        <input
          type="text"
          className="pw-judge-reason"
          aria-label="判断依据（可选）"
          value={reasonNote}
          onChange={(e) => setReasonNote(e.target.value)}
          placeholder="判断依据（可选）"
        />
      ) : null}

      <div className="pw-judge-row">
        {(
          [
            { val: "对" as const, keyLabel: "T", Icon: Check },
            { val: "错" as const, keyLabel: inkActive ? null : "F", Icon: X },
          ] as const
        ).map(({ val, keyLabel, Icon }) => {
          const isPicked = picked === val;
          const isCorrectChoice = correctValue === val;
          const cls = [
            "pw-judge-btn",
            gradedOutcome && isCorrectChoice ? "is-correct" : "",
            gradedOutcome && isPicked && !isCorrectChoice ? "is-wrong" : "",
          ]
            .filter(Boolean)
            .join(" ");
          return (
            <button
              key={val}
              type="button"
              className={cls}
              disabled={Boolean(gradedOutcome)}
              onClick={() => submitJudge(val)}
            >
              {keyLabel ? <span className="pw-keycap">{keyLabel}</span> : null}
              <Icon size={17} />
              <span>{val}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
};
