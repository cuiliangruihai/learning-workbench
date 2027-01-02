import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, ChevronUp, Code2, Terminal } from "lucide-react";
import { RichText } from "../components/RichText";
import { gradeFill } from "../grading";
import type { GradeDetail } from "../types";
import type { AdapterRenderProps } from "./types";

/**
 * 3. 填空题交互（统一呈现为「填空题」，内部按题目结构自适应：
 *    句内填空 / 代码挖空 / 输出结果预测 / 表格填值）
 */
export const FillRenderer: React.FC<AdapterRenderProps<"fill">> = (props) => {
  const { payload } = props.question;
  if (payload.variant === "inline") return <InlineFillView {...props} payload={payload} />;
  if (payload.variant === "code") return <CodeFillView {...props} payload={payload} />;
  if (payload.variant === "output") return <OutputFillView {...props} payload={payload} />;
  return <TableFillView {...props} payload={payload} />;
};

/* ---------- Variant 1: 句内填空 ---------- */
const InlineFillView: React.FC<
  AdapterRenderProps<"fill"> & {
    payload: Extract<AdapterRenderProps<"fill">["question"]["payload"], { variant: "inline" }>;
  }
> = ({
  question,
  payload,
  gradedOutcome,
  gradeResult,
  stemOnPaper = false,
  onHasAttemptDraftChange,
  onAutoGradeSubmit,
  onOpenKnowledge,
}) => {
  const blankCount = Math.max(1, payload.expectedBlanks.length);
  const [values, setValues] = useState<string[]>(() => Array(blankCount).fill(""));
  const inputRefs = useRef<Array<HTMLInputElement | null>>([]);

  useEffect(() => {
    setValues(Array(Math.max(1, payload.expectedBlanks.length)).fill(""));
    inputRefs.current = [];
  }, [question.id, payload.expectedBlanks.length]);

  useEffect(() => {
    onHasAttemptDraftChange?.(values.some((v) => v.trim().length > 0));
  }, [values, onHasAttemptDraftChange]);

  const segments = useMemo(() => question.stem.split(/`?_{4,}`?/g), [question.stem]);
  const hasInlineSlots = segments.length > 1;

  const handleSubmit = () => {
    if (gradedOutcome) return;
    const grade = gradeFill(payload, values);
    onAutoGradeSubmit({
      gradeResult: grade,
      userAnswer: values.map((v) => v.trim() || "（空）").join("、"),
    });
  };

  const handleInputKeyDown = (idx: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    if (idx + 1 < blankCount) {
      inputRefs.current[idx + 1]?.focus();
    } else {
      handleSubmit();
    }
  };

  const detailAt = (idx: number) => gradeResult?.details?.[idx];

  return (
    <form
      className="pw-fill-inline-wrap"
      onSubmit={(e) => {
        e.preventDefault();
        handleSubmit();
      }}
    >
      {stemOnPaper ? (
        <div className="pw-fill-area is-compact-pad">
          <div className="pw-fill-inputs">
            {payload.expectedBlanks.map((exp, idx) => {
              const detail = detailAt(idx);
              const rowClass = [
                "pw-fill-row",
                gradedOutcome && detail ? (detail.ok ? "is-correct" : "is-wrong") : "",
              ]
                .filter(Boolean)
                .join(" ");
              return (
                <div key={idx} className={rowClass}>
                  <span className="pw-keycap">{idx + 1}</span>
                  <input
                    ref={(el) => {
                      inputRefs.current[idx] = el;
                    }}
                    type="text"
                    value={values[idx] || ""}
                    disabled={Boolean(gradedOutcome)}
                    aria-label={`填空 ${idx + 1}`}
                    onChange={(e) => {
                      const next = [...values];
                      next[idx] = e.target.value;
                      setValues(next);
                    }}
                    onKeyDown={(e) => handleInputKeyDown(idx, e)}
                  />
                  {gradedOutcome && detail && !detail.ok ? (
                    <span className="pw-fill-expected">参考：{exp}</span>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      ) : hasInlineSlots ? (
        <div className="pw-inline-sentence">
          {segments.map((seg, idx) => {
            const slotIdx = idx;
            const hasSlot = slotIdx < segments.length - 1;
            const detail = detailAt(slotIdx);
            const expectedLen = (payload.expectedBlanks[slotIdx] || "").length;
            const widthCh = Math.min(28, Math.max(9, expectedLen + 3));
            const inputClass = [
              "pw-inline-input",
              gradedOutcome && detail ? (detail.ok ? "is-correct" : "is-wrong") : "",
            ]
              .filter(Boolean)
              .join(" ");

            return (
              <React.Fragment key={idx}>
                {seg ? <RichText inline text={seg} onWikiClick={onOpenKnowledge} /> : null}
                {hasSlot ? (
                  <span className="pw-inline-blank-group">
                    <input
                      ref={(el) => {
                        inputRefs.current[slotIdx] = el;
                      }}
                      type="text"
                      className={inputClass}
                      style={{ width: `${widthCh}ch` }}
                      value={values[slotIdx] || ""}
                      disabled={Boolean(gradedOutcome)}
                      placeholder={`空 ${slotIdx + 1}`}
                      aria-label={`填空 ${slotIdx + 1}`}
                      onChange={(e) => {
                        const next = [...values];
                        next[slotIdx] = e.target.value;
                        setValues(next);
                      }}
                      onKeyDown={(e) => handleInputKeyDown(slotIdx, e)}
                    />
                    {gradedOutcome && detail && !detail.ok && detail.expected ? (
                      <span className="pw-inline-correction">→ {detail.expected}</span>
                    ) : null}
                  </span>
                ) : null}
              </React.Fragment>
            );
          })}
        </div>
      ) : (
        <div className="pw-fill-area">
          <div className="pw-stem">
            <RichText text={question.stem} onWikiClick={onOpenKnowledge} />
          </div>
          <div className="pw-fill-inputs">
            {payload.expectedBlanks.map((exp, idx) => {
              const detail = detailAt(idx);
              const rowClass = [
                "pw-fill-row",
                gradedOutcome && detail ? (detail.ok ? "is-correct" : "is-wrong") : "",
              ]
                .filter(Boolean)
                .join(" ");
              return (
                <div key={idx} className={rowClass}>
                  <span className="pw-keycap">{idx + 1}</span>
                  <input
                    ref={(el) => {
                      inputRefs.current[idx] = el;
                    }}
                    type="text"
                    value={values[idx] || ""}
                    disabled={Boolean(gradedOutcome)}
                    aria-label={`填空 ${idx + 1}`}
                    onChange={(e) => {
                      const next = [...values];
                      next[idx] = e.target.value;
                      setValues(next);
                    }}
                    onKeyDown={(e) => handleInputKeyDown(idx, e)}
                  />
                  {gradedOutcome && detail && !detail.ok ? (
                    <span className="pw-fill-expected">参考：{exp}</span>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {!gradedOutcome ? (
        <div className="pw-btn-row">
          <button type="submit" className="pw-btn pw-btn-primary">
            <Check size={15} aria-hidden="true" />
            <span>核对答案（Enter）</span>
          </button>
        </div>
      ) : null}
    </form>
  );
};

/* ---------- Variant 2: 代码挖空填空 ---------- */
const CodeFillView: React.FC<
  AdapterRenderProps<"fill"> & {
    payload: Extract<AdapterRenderProps<"fill">["question"]["payload"], { variant: "code" }>;
  }
> = ({
  question,
  payload,
  gradedOutcome,
  gradeResult,
  onHasAttemptDraftChange,
  onAutoGradeSubmit,
  onOpenKnowledge,
}) => {
  const [slotMap, setSlotMap] = useState<Record<string, string>>({});
  const inputRefs = useRef<Record<string, HTMLInputElement | null>>({});

  useEffect(() => {
    setSlotMap({});
    inputRefs.current = {};
  }, [question.id]);

  useEffect(() => {
    onHasAttemptDraftChange?.(Object.values(slotMap).some((v) => v.trim().length > 0));
  }, [slotMap, onHasAttemptDraftChange]);

  const tokens = useMemo(() => payload.codeTemplate.split(/(\[\d+\])/g), [payload.codeTemplate]);
  const slotByIndex = useMemo(() => {
    const map = new Map<number, (typeof payload.slots)[number]>();
    for (const s of payload.slots) map.set(s.index, s);
    return map;
  }, [payload.slots]);

  const orderedSlotKeys = useMemo(() => payload.slots.map((s) => String(s.index)), [payload.slots]);

  const handleSubmit = () => {
    if (gradedOutcome) return;
    const grade = gradeFill(payload, slotMap);
    const formatted = payload.slots
      .map((s) => `[${s.index}] ${(slotMap[String(s.index)] || "").trim() || "（空）"}`)
      .join("  ");
    onAutoGradeSubmit({
      gradeResult: grade,
      userAnswer: formatted,
    });
  };

  const detailByLabel = useMemo(() => {
    const map = new Map<string, GradeDetail>();
    for (const d of gradeResult?.details || []) map.set(d.label, d);
    return map;
  }, [gradeResult]);

  return (
    <form
      className="pw-code-cloze-wrap"
      onSubmit={(e) => {
        e.preventDefault();
        handleSubmit();
      }}
    >
      <div className="pw-stem">
        <RichText text={payload.intro} onWikiClick={onOpenKnowledge} />
      </div>

      <div className="pw-code-cloze-box">
        <div className="pw-code-cloze-header">
          <span className="pw-code-cloze-lang">
            <Code2 size={14} />
            <span>{payload.language || "code"}</span>
          </span>
          <span className="pw-muted">共 {payload.slots.length} 空</span>
        </div>

        <pre className={`pw-code-cloze-pre ${payload.inlineMode ? "is-wrap" : ""}`}>
          <code>
            {tokens.map((tok, i) => {
              const m = tok.match(/^\[(\d+)\]$/);
              if (!m) return <React.Fragment key={i}>{tok}</React.Fragment>;
              const slotIdx = Number(m[1]);
              const slot = slotByIndex.get(slotIdx);
              if (!slot) return <React.Fragment key={i}>{tok}</React.Fragment>;

              const key = String(slotIdx);
              const detail = detailByLabel.get(slot.label);
              const widthCh = Math.min(24, Math.max(7, slot.expected.length + 2));
              const cls = [
                "pw-code-slot-input",
                gradedOutcome && detail ? (detail.ok ? "is-correct" : "is-wrong") : "",
              ]
                .filter(Boolean)
                .join(" ");

              return (
                <span key={`${key}-${i}`} className="pw-code-slot-wrap">
                  <input
                    ref={(el) => {
                      inputRefs.current[key] = el;
                    }}
                    type="text"
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck={false}
                    className={cls}
                    style={{ width: `${widthCh}ch` }}
                    value={slotMap[key] || ""}
                    disabled={Boolean(gradedOutcome)}
                    placeholder={slot.label}
                    aria-label={`代码填空 ${slot.label}`}
                    onChange={(e) => setSlotMap((prev) => ({ ...prev, [key]: e.target.value }))}
                    onKeyDown={(e) => {
                      if (e.key !== "Enter") return;
                      e.preventDefault();
                      const pos = orderedSlotKeys.indexOf(key);
                      const nextKey = orderedSlotKeys[pos + 1];
                      if (nextKey && inputRefs.current[nextKey]) {
                        inputRefs.current[nextKey]?.focus();
                      } else {
                        handleSubmit();
                      }
                    }}
                  />
                  {gradedOutcome && detail && !detail.ok ? (
                    <span className="pw-code-slot-fix">→ {slot.expected}</span>
                  ) : null}
                </span>
              );
            })}
          </code>
        </pre>
      </div>

      {!gradedOutcome ? (
        <div className="pw-btn-row">
          <button type="submit" className="pw-btn pw-btn-primary">
            <Check size={15} aria-hidden="true" />
            <span>核对答案（Enter）</span>
          </button>
        </div>
      ) : null}
    </form>
  );
};

/* ---------- Variant 3: 代码输出填空 ---------- */
const OutputFillView: React.FC<
  AdapterRenderProps<"fill"> & {
    payload: Extract<AdapterRenderProps<"fill">["question"]["payload"], { variant: "output" }>;
  }
> = ({
  question,
  payload,
  gradedOutcome,
  draftText,
  onHasAttemptDraftChange,
  onDraftTextChange,
  onAutoGradeSubmit,
  onOpenKnowledge,
}) => {
  const [output, setOutput] = useState("");
  const [showScratch, setShowScratch] = useState(false);
  const outputId = useId();

  useEffect(() => {
    setOutput("");
    setShowScratch(false);
  }, [question.id]);

  useEffect(() => {
    onHasAttemptDraftChange?.(output.trim().length > 0);
  }, [output, onHasAttemptDraftChange]);

  const handleSubmit = () => {
    if (gradedOutcome) return;
    const grade = gradeFill(payload, output);
    onAutoGradeSubmit({
      gradeResult: grade,
      userAnswer: output.trim() || "（空）",
    });
  };

  return (
    <div className="pw-code-trace-wrap">
      <div className="pw-stem">
        <RichText text={payload.intro} onWikiClick={onOpenKnowledge} />
      </div>

      <div className="pw-code-block">
        {payload.language ? <span className="pw-code-lang">{payload.language}</span> : null}
        <pre>
          <code>{payload.code}</code>
        </pre>
      </div>

      <form
        className="pw-trace-output-box"
        onSubmit={(e) => {
          e.preventDefault();
          handleSubmit();
        }}
      >
        <label htmlFor={outputId} className="pw-trace-prompt">
          <Terminal size={14} aria-hidden="true" />
          <span>输出结果</span>
        </label>
        <input
          id={outputId}
          type="text"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          className={`pw-trace-input ${
            gradedOutcome ? (gradedOutcome === "correct" ? "is-correct" : "is-wrong") : ""
          }`}
          value={output}
          disabled={Boolean(gradedOutcome)}
          onChange={(e) => setOutput(e.target.value)}
        />
        {!gradedOutcome ? (
          <button type="submit" className="pw-btn pw-btn-primary pw-btn-sm">
            <Check size={14} aria-hidden="true" />
            <span>核对答案</span>
          </button>
        ) : null}
      </form>

      <div>
        <button
          type="button"
          className="pw-btn pw-btn-ghost pw-btn-xs"
          aria-expanded={showScratch}
          onClick={() => setShowScratch((v) => !v)}
        >
          <span>{showScratch ? "收起变量追踪草稿" : "展开变量追踪草稿"}</span>
          {showScratch ? (
            <ChevronUp size={13} aria-hidden="true" />
          ) : (
            <ChevronDown size={13} aria-hidden="true" />
          )}
        </button>
        {showScratch ? (
          <textarea
            rows={4}
            className="pw-trace-scratch"
            aria-label="变量追踪草稿"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            style={{ marginTop: 8 }}
            value={draftText}
            onChange={(e) => onDraftTextChange(e.target.value)}
          />
        ) : null}
      </div>
    </div>
  );
};

/* ---------- Variant 4: 表格填空 ---------- */
const TableFillView: React.FC<
  AdapterRenderProps<"fill"> & {
    payload: Extract<AdapterRenderProps<"fill">["question"]["payload"], { variant: "table" }>;
  }
> = ({
  question,
  payload,
  gradedOutcome,
  gradeResult,
  onHasAttemptDraftChange,
  onAutoGradeSubmit,
  onOpenKnowledge,
}) => {
  const [cellMap, setCellMap] = useState<Record<string, string>>({});
  const inputRefs = useRef<Record<string, HTMLInputElement | null>>({});

  useEffect(() => {
    setCellMap({});
    inputRefs.current = {};
  }, [question.id]);

  useEffect(() => {
    onHasAttemptDraftChange?.(Object.values(cellMap).some((v) => v.trim().length > 0));
  }, [cellMap, onHasAttemptDraftChange]);

  const orderedBlankIds = useMemo(() => {
    const ids: string[] = [];
    for (const row of payload.rows) {
      for (const cell of row) {
        if (cell.blankId) ids.push(cell.blankId);
      }
    }
    return ids;
  }, [payload.rows]);

  const detailByIndex = useMemo(() => {
    const map = new Map<string, GradeDetail>();
    let idx = 0;
    for (const row of payload.rows) {
      for (const cell of row) {
        if (!cell.blankId || !cell.expected) continue;
        const d = gradeResult?.details?.[idx];
        if (d) map.set(cell.blankId, d);
        idx++;
      }
    }
    return map;
  }, [payload.rows, gradeResult]);

  const handleSubmit = () => {
    if (gradedOutcome) return;
    const grade = gradeFill(payload, cellMap);
    const summaryAns = orderedBlankIds
      .map((id) => `${id}=${(cellMap[id] || "").trim() || "（空）"}`)
      .join(" | ");
    onAutoGradeSubmit({
      gradeResult: grade,
      userAnswer: summaryAns,
    });
  };

  return (
    <form
      className="pw-table-fill-wrap"
      onSubmit={(e) => {
        e.preventDefault();
        handleSubmit();
      }}
    >
      {payload.caption ? (
        <div className="pw-adapter-tip">
          <span>{payload.caption}</span>
        </div>
      ) : null}

      <div className="pw-table-scroll">
        <table className="pw-drill-table">
          <thead>
            <tr>
              {payload.headers.map((h, i) => (
                <th key={i}>
                  <RichText inline text={h} onWikiClick={onOpenKnowledge} />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {payload.rows.map((row, rIdx) => (
              <tr key={rIdx}>
                {row.map((cell, cIdx) => {
                  if (!cell.blankId) {
                    return (
                      <td key={cIdx} className="pw-table-fixed">
                        <RichText inline text={cell.text || ""} onWikiClick={onOpenKnowledge} />
                      </td>
                    );
                  }
                  const bid = cell.blankId;
                  const detail = detailByIndex.get(bid);
                  const cls = [
                    "pw-table-input",
                    gradedOutcome && detail ? (detail.ok ? "is-correct" : "is-wrong") : "",
                  ]
                    .filter(Boolean)
                    .join(" ");

                  return (
                    <td key={cIdx} className="pw-table-blank-cell">
                      <input
                        ref={(el) => {
                          inputRefs.current[bid] = el;
                        }}
                        type="text"
                        className={cls}
                        value={cellMap[bid] || ""}
                        disabled={Boolean(gradedOutcome)}
                        placeholder={cell.placeholder || ""}
                        aria-label={`${payload.headers[cIdx] || "表格"} 第 ${rIdx + 1} 行`}
                        onChange={(e) => setCellMap((prev) => ({ ...prev, [bid]: e.target.value }))}
                        onKeyDown={(e) => {
                          if (e.key !== "Enter") return;
                          e.preventDefault();
                          const pos = orderedBlankIds.indexOf(bid);
                          const nextId = orderedBlankIds[pos + 1];
                          if (nextId && inputRefs.current[nextId]) {
                            inputRefs.current[nextId]?.focus();
                          } else {
                            handleSubmit();
                          }
                        }}
                      />
                      {gradedOutcome && detail && !detail.ok && cell.expected ? (
                        <span className="pw-table-fix">→ {cell.expected}</span>
                      ) : null}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {!gradedOutcome ? (
        <div className="pw-btn-row">
          <button type="submit" className="pw-btn pw-btn-primary">
            <Check size={15} aria-hidden="true" />
            <span>核对答案（Enter）</span>
          </button>
        </div>
      ) : null}
    </form>
  );
};
