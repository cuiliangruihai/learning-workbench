import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "area[href]",
  "button:not([disabled])",
  'input:not([disabled]):not([type="hidden"])',
  "select:not([disabled])",
  "textarea:not([disabled])",
  "summary",
  '[tabindex]:not([tabindex="-1"])',
  '[contenteditable="true"]',
].join(",");

const INTERACTIVE_TARGET_SELECTOR = [
  "button",
  "a[href]",
  "input",
  "textarea",
  "select",
  "summary",
  '[role="button"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[role="menuitemcheckbox"]',
  '[role="menuitemradio"]',
  '[role="radio"]',
  '[role="option"]',
  '[contenteditable="true"]',
].join(",");

export function isCoarsePointer(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(pointer: coarse)").matches;
}

export function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(target.closest(INTERACTIVE_TARGET_SELECTOR));
}

export function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter((el) => {
    if (el.hasAttribute("disabled") || el.closest("[inert]")) return false;
    if (el.hidden || el.closest("[hidden]")) return false;
    return true;
  });
}

export function restoreFocus(
  preferred: HTMLElement | null | undefined,
  fallback?: HTMLElement | null,
): void {
  const tryFocus = (el: HTMLElement | null | undefined): boolean => {
    if (!el || !el.isConnected) return false;
    if (el.hasAttribute("disabled") || el.closest("[inert]") || el.closest("[hidden]")) {
      return false;
    }
    el.focus({ preventScroll: true });
    return document.activeElement === el;
  };
  if (!tryFocus(preferred)) {
    tryFocus(fallback);
  }
}

export function submitOnModEnter(e: ReactKeyboardEvent<HTMLTextAreaElement>): void {
  if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
  if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key === "Enter") {
    e.preventDefault();
    e.currentTarget.form?.requestSubmit();
  }
}

export function handleMenuKeyDown(
  e: ReactKeyboardEvent<HTMLElement>,
  menuEl: HTMLElement | null,
  onClose?: () => void,
): void {
  if (!menuEl) return;
  const items = [
    ...menuEl.querySelectorAll<HTMLElement>(
      '[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], button',
    ),
  ].filter((el) => !el.hasAttribute("disabled") && !el.hidden);
  if (items.length === 0) return;

  const currentIdx = items.indexOf(document.activeElement as HTMLElement);
  if (e.key === "ArrowDown") {
    e.preventDefault();
    const next = currentIdx < 0 ? 0 : (currentIdx + 1) % items.length;
    items[next]?.focus();
  } else if (e.key === "ArrowUp") {
    e.preventDefault();
    const prev = currentIdx <= 0 ? items.length - 1 : currentIdx - 1;
    items[prev]?.focus();
  } else if (e.key === "Home") {
    e.preventDefault();
    items[0]?.focus();
  } else if (e.key === "End") {
    e.preventDefault();
    items[items.length - 1]?.focus();
  } else if (e.key === "Tab" && onClose) {
    onClose();
  } else if (e.key === "Escape" && onClose) {
    e.preventDefault();
    e.stopPropagation();
    onClose();
  }
}

export function handleHorizontalRovingKeyDown(
  e: ReactKeyboardEvent<HTMLElement>,
  containerEl: HTMLElement | null,
  itemSelector: string,
  onSelectIndex?: (index: number) => void,
): void {
  if (!containerEl) return;
  const items = [...containerEl.querySelectorAll<HTMLElement>(itemSelector)].filter(
    (el) => !el.hasAttribute("disabled") && !el.hidden,
  );
  if (items.length === 0) return;
  const currentIdx = items.indexOf(document.activeElement as HTMLElement);
  if (currentIdx < 0) return;

  let nextIdx = -1;
  if (e.key === "ArrowRight") nextIdx = (currentIdx + 1) % items.length;
  else if (e.key === "ArrowLeft") nextIdx = (currentIdx - 1 + items.length) % items.length;
  else if (e.key === "Home") nextIdx = 0;
  else if (e.key === "End") nextIdx = items.length - 1;

  if (nextIdx >= 0) {
    e.preventDefault();
    e.stopPropagation();
    items[nextIdx]?.focus();
    onSelectIndex?.(nextIdx);
  }
}

export interface UseDialogFocusOptions {
  open: boolean;
  containerRef: RefObject<HTMLElement | null>;
  initialFocusRef?: RefObject<HTMLElement | null>;
  fallbackFocusRef?: RefObject<HTMLElement | null>;
  onClose?: () => void;
  closeOnEscape?: boolean;
  trapFocus?: boolean;
  closeOnOutsidePointerDown?: boolean;
  ignoreOutsideRef?: RefObject<HTMLElement | null>;
  restoreOnClose?: boolean;
}

/**
 * Manages accessible dialog/popover/drawer focus:
 * - Captures trigger element on open
 * - On touch (pointer: coarse), focuses the dialog container itself instead of first input
 * - Traps Tab / Shift+Tab when `trapFocus` is true
 * - Closes on Escape (unless `closeOnEscape` is false)
 * - Restores focus to trigger (or fallback) when closed
 */
export function useDialogFocus({
  open,
  containerRef,
  initialFocusRef,
  fallbackFocusRef,
  onClose,
  closeOnEscape = true,
  trapFocus = true,
  closeOnOutsidePointerDown = false,
  ignoreOutsideRef,
  restoreOnClose = true,
}: UseDialogFocusOptions): void {
  const optionsRef = useRef({
    initialFocusRef,
    fallbackFocusRef,
    onClose,
    closeOnEscape,
    trapFocus,
    closeOnOutsidePointerDown,
    ignoreOutsideRef,
    restoreOnClose,
  });
  optionsRef.current = {
    initialFocusRef,
    fallbackFocusRef,
    onClose,
    closeOnEscape,
    trapFocus,
    closeOnOutsidePointerDown,
    ignoreOutsideRef,
    restoreOnClose,
  };
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;

    const prev = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    previousFocusRef.current = prev;

    const container = containerRef.current;
    if (container) {
      const initEl = optionsRef.current.initialFocusRef?.current;
      if (isCoarsePointer()) {
        if (!container.hasAttribute("tabindex")) container.tabIndex = -1;
        container.focus({ preventScroll: true });
      } else if (initEl && !initEl.hasAttribute("disabled")) {
        initEl.focus({ preventScroll: true });
      } else {
        const focusables = getFocusableElements(container);
        const preferred =
          focusables.find((el) => !el.matches("button[aria-label='关闭']")) ?? focusables[0];
        if (preferred) {
          preferred.focus({ preventScroll: true });
        } else {
          if (!container.hasAttribute("tabindex")) container.tabIndex = -1;
          container.focus({ preventScroll: true });
        }
      }
    }

    const onKeyDown = (e: KeyboardEvent) => {
      const opts = optionsRef.current;
      if (e.key === "Escape" && opts.closeOnEscape && opts.onClose) {
        if (e.isComposing) return;
        e.preventDefault();
        e.stopPropagation();
        opts.onClose();
        return;
      }

      if (e.key === "Tab" && opts.trapFocus && containerRef.current) {
        const focusables = getFocusableElements(containerRef.current);
        if (focusables.length === 0) {
          e.preventDefault();
          containerRef.current.focus({ preventScroll: true });
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement as HTMLElement | null;
        if (e.shiftKey) {
          if (!active || active === first || !containerRef.current.contains(active)) {
            e.preventDefault();
            last.focus({ preventScroll: true });
          }
        } else if (!active || active === last || !containerRef.current.contains(active)) {
          e.preventDefault();
          first.focus({ preventScroll: true });
        }
      }
    };

    const onPointerDown = (e: PointerEvent) => {
      const opts = optionsRef.current;
      if (!opts.closeOnOutsidePointerDown || !opts.onClose) return;
      const target = e.target as Node | null;
      if (!target) return;
      if (containerRef.current?.contains(target)) return;
      if (opts.ignoreOutsideRef?.current?.contains(target)) return;
      opts.onClose();
    };

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointerdown", onPointerDown, true);

    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
      if (optionsRef.current.restoreOnClose) {
        const fallback = optionsRef.current.fallbackFocusRef?.current ?? null;
        const target = previousFocusRef.current;
        previousFocusRef.current = null;
        window.requestAnimationFrame(() => {
          const active = document.activeElement;
          if (!active || active === document.body || active === document.documentElement) {
            restoreFocus(target, fallback);
          }
        });
      }
    };
  }, [open, containerRef]);
}
