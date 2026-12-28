import { useEffect, useEffectEvent } from "react";
import type { ChoiceOption } from "./types";

export function isEditing(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.matches("input, textarea, select") || target.isContentEditable)
  );
}

export function hasCommandModifier(event: KeyboardEvent): boolean {
  return event.metaKey || event.ctrlKey || event.altKey;
}

export function usePracticeKeyDown(handleKey: (event: KeyboardEvent) => void) {
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing) return;
    handleKey(event);
  });

  useEffect(() => {
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}

export function useAnswerShortcut(handleKey: (event: KeyboardEvent) => void) {
  usePracticeKeyDown((event) => {
    if (isEditing(event.target) || hasCommandModifier(event)) return;
    handleKey(event);
  });
}

// 演草纸占用数字键、E（橡皮）和 F（专注）。展开和收起侧栏时使用同一套选项键。
export function choiceShortcut(key: string, options: ChoiceOption[], inkActive: boolean) {
  if (!inkActive && /^[1-6]$/.test(key)) return options[Number(key) - 1]?.key;
  const letter = key.toUpperCase();
  if (!(inkActive ? /^[A-D]$/ : /^[A-F]$/).test(letter)) return;
  return options.find((option) => option.key === letter)?.key;
}
