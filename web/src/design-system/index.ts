import "./tokens.css";
import "./motion.css";

export {
  EASING_CURVES,
  MOTION_DURATIONS,
  SPRING_CURVES,
  createDragTiltController,
  prefersReducedMotion,
  useFlipGroup,
  useSlidingIndicator,
  type DragTiltController,
  type DragTiltState,
  type FlipGroupOptions,
  type SlidingIndicatorOptions,
  type SlidingIndicatorResult,
} from "./motion";

export {
  getFocusableElements,
  handleHorizontalRovingKeyDown,
  handleMenuKeyDown,
  isCoarsePointer,
  isInteractiveTarget,
  restoreFocus,
  submitOnModEnter,
  useDialogFocus,
  type UseDialogFocusOptions,
} from "./controls";

export type ThemeMode = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

export function getSystemPrefersDark(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

export function resolveTheme(mode: ThemeMode, prefersDark = getSystemPrefersDark()): ResolvedTheme {
  if (mode === "light" || mode === "dark") return mode;
  return prefersDark ? "dark" : "light";
}

/**
 * Applies `theme-light` / `theme-dark` + `data-theme` to `document.documentElement`
 * (and `document.body` when targeting the main document).
 */
export function applyTheme(mode: ThemeMode, root?: HTMLElement): ResolvedTheme {
  const resolved = resolveTheme(mode);
  const target = root ?? (typeof document !== "undefined" ? document.documentElement : null);
  if (!target) return resolved;

  const isDark = resolved === "dark";
  target.classList.toggle("theme-dark", isDark);
  target.classList.toggle("theme-light", !isDark);
  target.dataset.theme = resolved;
  target.dataset.themeMode = mode;

  if (!root && typeof document !== "undefined" && document.body) {
    document.body.classList.toggle("theme-dark", isDark);
    document.body.classList.toggle("theme-light", !isDark);
  }

  return resolved;
}

/**
 * Applies theme immediately and reacts to OS `prefers-color-scheme` changes when `mode === "system"`.
 */
export function watchSystemTheme(
  mode: ThemeMode,
  onChange?: (resolved: ResolvedTheme) => void,
  root?: HTMLElement,
): () => void {
  const initial = applyTheme(mode, root);
  onChange?.(initial);

  if (
    mode !== "system" ||
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function"
  ) {
    return () => {};
  }

  const mql = window.matchMedia("(prefers-color-scheme: dark)");
  const listener = () => {
    const next = applyTheme("system", root);
    onChange?.(next);
  };
  mql.addEventListener("change", listener);
  return () => mql.removeEventListener("change", listener);
}
