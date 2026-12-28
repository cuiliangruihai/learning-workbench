import { useEffect, useState } from "react";

export type ResolvedDocumentTheme = "light" | "dark";

export function resolveDocumentTheme(): ResolvedDocumentTheme {
  if (typeof document === "undefined") return "light";
  const root = document.documentElement;
  if (root.dataset.theme === "dark" || root.classList.contains("theme-dark")) {
    return "dark";
  }
  return "light";
}

export function subscribeDocumentTheme(
  onChange: (theme: ResolvedDocumentTheme) => void,
): () => void {
  if (typeof document === "undefined" || typeof MutationObserver === "undefined") {
    return () => {};
  }
  let current = resolveDocumentTheme();
  const observer = new MutationObserver(() => {
    const next = resolveDocumentTheme();
    if (next !== current) {
      current = next;
      onChange(next);
    }
  });
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "data-theme"],
  });
  return () => observer.disconnect();
}

export function useDocumentTheme(): ResolvedDocumentTheme {
  const [theme, setTheme] = useState<ResolvedDocumentTheme>(() => resolveDocumentTheme());
  useEffect(() => subscribeDocumentTheme(setTheme), []);
  return theme;
}
