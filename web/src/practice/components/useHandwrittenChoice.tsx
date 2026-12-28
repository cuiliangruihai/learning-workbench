import { useEffect, useEffectEvent, useState } from "react";
import { Check } from "lucide-react";
import type { AdapterRenderProps } from "../adapters/types";
import { gradeChoice } from "../grading";
import { recognizeChoiceLetter, type ChoiceRecognitionResult, type InkStroke } from "../ink";
import { choiceShortcut, useAnswerShortcut } from "../shortcuts";
import type { QuestionItem } from "../types";

const RECOGNITION_DELAY_MS = 550;
const CONFIRMATION_DELAY_MS = 1100;

type Choice = QuestionItem<"choice">;
type PendingChoice =
  | { question: Choice; strokes: InkStroke[] }
  | { question: Choice; result: ChoiceRecognitionResult };

interface HandwrittenChoiceProps {
  question?: Choice;
  sideOpen: boolean;
  onSubmit: AdapterRenderProps<"choice">["onAutoGradeSubmit"];
  onRewrite: () => void;
}

export function useHandwrittenChoice({
  question,
  sideOpen,
  onSubmit,
  onRewrite,
}: HandwrittenChoiceProps) {
  const [pending, setPending] = useState<PendingChoice | null>(null);
  const result =
    pending && pending.question === question && "result" in pending ? pending.result : null;
  const suggested = result && !result.lowConfidence ? result.letter : undefined;

  function cancel() {
    setPending(null);
  }

  function rewrite() {
    cancel();
    onRewrite();
  }

  function submit(key: string) {
    if (!question || !question.payload.options.some((option) => option.key === key)) return;
    cancel();
    onSubmit({ gradeResult: gradeChoice(question.payload, [key]), userAnswer: key });
  }

  // 识别和自动提交共用一个待处理答案。重写、改选、核对或切题都会取消旧计时器。
  const confirm = useEffectEvent(() => {
    if (suggested) submit(suggested);
  });
  useEffect(() => {
    if (!pending) return;
    if (pending.question !== question) {
      setPending(null);
      return;
    }
    if ("strokes" in pending) {
      const timer = window.setTimeout(() => {
        const keys = question.payload.options.map((option) => option.key);
        const recognition = recognizeChoiceLetter(pending.strokes, keys);
        setPending(recognition ? { question, result: recognition } : null);
      }, RECOGNITION_DELAY_MS);
      return () => window.clearTimeout(timer);
    }
    if (!suggested) return;
    const timer = window.setTimeout(confirm, CONFIRMATION_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [question, pending, suggested]);

  // 侧栏展开时由 ChoiceRenderer 的选项按钮处理快捷键。
  useAnswerShortcut((event) => {
    if (!question || sideOpen) return;
    const picked =
      event.key === "Enter" ? suggested : choiceShortcut(event.key, question.payload.options, true);
    if (!picked) return;
    event.preventDefault();
    submit(picked);
  });

  const controls = result ? (
    <>
      {suggested ? (
        <>
          <span className="pw-choice-recog-label is-ok" data-testid="choice-recognized-letter">
            识别为 <strong>{suggested}</strong>
          </span>
          <button
            type="button"
            className="pw-ink-hud-btn is-compact is-active"
            onClick={() => submit(suggested)}
          >
            <Check size={12} />
            <span>确认</span>
          </button>
        </>
      ) : (
        <span className="pw-choice-recog-label is-warn">未认清，重写或点选：</span>
      )}
      {question?.payload.options
        .filter(({ key }) => key !== suggested)
        .map(({ key }) => (
          <button
            key={key}
            type="button"
            className="pw-ink-hud-btn is-compact"
            onClick={() => submit(key)}
            title={suggested ? `改为 ${key}` : undefined}
          >
            {key}
          </button>
        ))}
      <button type="button" className="pw-ink-hud-btn is-compact" onClick={rewrite}>
        重写
      </button>
    </>
  ) : null;

  return {
    controls,
    cancel,
    onSlotChange: question
      ? (strokes: InkStroke[]) => setPending(strokes.length ? { question, strokes } : null)
      : undefined,
  };
}
