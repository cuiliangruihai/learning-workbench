import { useRef } from "react";
import { BookOpen, Code2, Edit3 } from "lucide-react";
import { useSlidingIndicator } from "@/design-system";

const modes = [
  ["live", "编辑", "实时预览模式", Edit3],
  ["reading", "阅读", "阅读模式", BookOpen],
  ["source", "源码", "源码模式", Code2],
] as const;

export type EditorMode = (typeof modes)[number][0];

export function EditorModeSwitch({
  mode,
  compact,
  onChange,
}: {
  mode: EditorMode;
  compact?: boolean;
  onChange: (next: EditorMode) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const glider = useSlidingIndicator(ref, mode, { selector: "button.is-active" });
  return (
    <div
      ref={ref}
      className={[
        "mw-mode-switch wb-sliding-track",
        compact && "mw-mode-switch-compact",
        glider.visible && "has-glider",
      ]
        .filter(Boolean)
        .join(" ")}
      role="group"
      aria-label={compact ? "抽屉编辑模式" : "编辑模式"}
    >
      {glider.visible && (
        <span
          className={"mw-mode-glider wb-sliding-pill" + (glider.animated ? " is-animated" : "")}
          style={glider.style}
          aria-hidden="true"
        />
      )}
      {modes.map(([value, label, title, Icon]) => (
        <button
          key={value}
          type="button"
          className={mode === value ? "is-active" : ""}
          aria-pressed={mode === value}
          title={title}
          onClick={() => onChange(value)}
        >
          <Icon size={compact ? 12 : 13} aria-hidden="true" />
          <span>{label}</span>
        </button>
      ))}
    </div>
  );
}
