import "./tokens.css";
import "./motion.css";

export {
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

export type ThemeMode = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

/**
 * 12 deterministic topic palette colors — exact match with Rust `mw-graph`
 * and the vault's `tab-colors` semantic palette.
 */
export const TOPIC_PALETTE_LIGHT: readonly string[] = [
  "#3e63dd",
  "#6e56cf",
  "#8e4ec6",
  "#d6409f",
  "#e54666",
  "#e54d2e",
  "#cc4e00",
  "#ab6400",
  "#5c7c2f",
  "#218358",
  "#0d8a7b",
  "#0d74ce",
] as const;

export const TOPIC_PALETTE_DARK: readonly string[] = [
  "#8da4ef",
  "#9e8cfc",
  "#d19dff",
  "#f65cb6",
  "#ff92ad",
  "#ff9592",
  "#ffb381",
  "#ffca16",
  "#bde56c",
  "#3dd68c",
  "#0bd8b6",
  "#7ce2fe",
] as const;

export const TOPIC_PALETTE_SIZE = 12;

/**
 * Deterministic topic hash matching Rust `mw-graph` and `MemoryBackendAdapter`.
 */
export function topicColorIndex(tag: string): number {
  const clean = String(tag).replace(/^#/, "");
  let hash = 0;
  for (const ch of clean) {
    hash = (hash * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
  }
  return hash % TOPIC_PALETTE_SIZE;
}

/**
 * Returns the CSS custom property or concrete hex color for a topic tag.
 */
export function topicColor(tag: string, theme?: ResolvedTheme): string {
  const idx = topicColorIndex(tag);
  if (theme === "light") return TOPIC_PALETTE_LIGHT[idx];
  if (theme === "dark") return TOPIC_PALETTE_DARK[idx];
  return `var(--mw-topic-${idx}, ${TOPIC_PALETTE_LIGHT[idx]})`;
}

export function topicColorByIndex(index: number, theme?: ResolvedTheme): string {
  const normalized = ((index % TOPIC_PALETTE_SIZE) + TOPIC_PALETTE_SIZE) % TOPIC_PALETTE_SIZE;
  if (theme === "light") return TOPIC_PALETTE_LIGHT[normalized];
  if (theme === "dark") return TOPIC_PALETTE_DARK[normalized];
  return `var(--mw-topic-${normalized}, ${TOPIC_PALETTE_LIGHT[normalized]})`;
}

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
