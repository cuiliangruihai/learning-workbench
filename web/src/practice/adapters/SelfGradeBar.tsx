import { useAnswerShortcut } from "../shortcuts";
import type { PracticeSettings } from "../types";
import type { AdapterRenderProps } from "./types";

const again = { outcome: "wrong", fsrsRating: 1, style: "is-again" } as const;
const hard = { outcome: "partial", fsrsRating: 2, style: "is-hard" } as const;
const good = { outcome: "correct", fsrsRating: 3, style: "is-good" } as const;
const easy = { outcome: "correct", fsrsRating: 4, style: "is-easy" } as const;

// 数字键对应当前按钮的位置。刷题和记忆卡的顺序不同。
const options = {
  drill: [
    { ...good, label: "独立做出" },
    { ...hard, label: "部分做出" },
    { ...again, label: "不会" },
  ],
  two: [
    { ...again, label: "重来" },
    { ...good, label: "记得" },
  ],
  four: [
    { ...again, label: "重来" },
    { ...hard, label: "较难" },
    { ...good, label: "记得" },
    { ...easy, label: "简单" },
  ],
};

interface SelfGradeBarProps extends Pick<AdapterRenderProps<"qa">, "mode" | "onSelfGrade"> {
  ratingMode: PracticeSettings["ratingMode"];
  showKeycaps: boolean;
  draftText?: string;
}

export function SelfGradeBar({
  mode,
  ratingMode,
  showKeycaps,
  draftText,
  onSelfGrade,
}: SelfGradeBarProps) {
  const grades = options[mode === "drill" ? "drill" : ratingMode];

  function submit({ outcome, fsrsRating }: (typeof grades)[number]) {
    onSelfGrade({ outcome, fsrsRating, userAnswer: draftText?.trim() || undefined });
  }

  useAnswerShortcut((event) => {
    if (!showKeycaps) return;
    const grade = grades.find((_, index) => event.key === String(index + 1));
    if (!grade) return;
    event.preventDefault();
    submit(grade);
  });

  return (
    <div className="pw-rating-bar" role="group" aria-label="自评">
      {grades.map((grade, index) => (
        <button
          key={grade.fsrsRating}
          type="button"
          className={`pw-rate-btn ${grade.style}`}
          onClick={() => submit(grade)}
        >
          {showKeycaps ? <span className="pw-keycap">{index + 1}</span> : null}
          {showKeycaps ? " " : null}
          <span>{grade.label}</span>
        </button>
      ))}
    </div>
  );
}
