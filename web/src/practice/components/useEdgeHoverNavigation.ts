import { useEffect, useRef, useState, type RefObject } from "react";

const EDGE_PX = 14;
const DWELL_MS = 280;
const COOLDOWN_MS = 900;

export interface UseEdgeHoverNavigationOptions {
  sheetRef: RefObject<HTMLElement | null>;
  canGoPrev: boolean;
  canGoNext: boolean;
  onEdgeNavigate?: (dir: -1 | 1) => void;
}

/**
 * Triggers prev/next question navigation when hovering a stylus near the left or right
 * edge of the paper sheet without pressing down, with dwell & cooldown guards.
 */
export function useEdgeHoverNavigation({
  sheetRef,
  canGoPrev,
  canGoNext,
  onEdgeNavigate,
}: UseEdgeHoverNavigationOptions): "left" | "right" | null {
  const [edgeDwell, setEdgeDwell] = useState<"left" | "right" | null>(null);
  const dwellTimerRef = useRef<number | null>(null);
  const cooldownUntilRef = useRef<number>(0);
  const needsExitRef = useRef<"left" | "right" | null>(null);

  const canGoPrevRef = useRef(canGoPrev);
  canGoPrevRef.current = canGoPrev;
  const canGoNextRef = useRef(canGoNext);
  canGoNextRef.current = canGoNext;
  const onEdgeNavigateRef = useRef(onEdgeNavigate);
  onEdgeNavigateRef.current = onEdgeNavigate;

  useEffect(() => {
    const sheetEl = sheetRef.current;
    if (!sheetEl) return;

    let cachedRect: { left: number; width: number } | null = null;
    const invalidateRect = () => {
      cachedRect = null;
    };

    const readRect = () => {
      if (cachedRect) return cachedRect;
      const rect = sheetEl.getBoundingClientRect();
      if (rect.width > 0) {
        cachedRect = { left: rect.left, width: rect.width };
        return cachedRect;
      }
      return null;
    };

    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(invalidateRect) : null;
    ro?.observe(sheetEl);

    const cancelDwell = () => {
      if (dwellTimerRef.current !== null) {
        window.clearTimeout(dwellTimerRef.current);
        dwellTimerRef.current = null;
      }
      setEdgeDwell(null);
    };

    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType !== "pen" || !onEdgeNavigateRef.current) {
        cancelDwell();
        return;
      }
      // Never interrupt active drawing/erasing near the paper edge.
      if (e.pressure > 0 || (e.buttons & 1) !== 0) {
        cancelDwell();
        return;
      }
      const rect = readRect();
      if (!rect) return;
      const relX = e.clientX - rect.left;
      let zone: "left" | "right" | null = null;
      if (relX <= EDGE_PX && canGoPrevRef.current) zone = "left";
      else if (relX >= rect.width - EDGE_PX && canGoNextRef.current) zone = "right";

      if (!zone) {
        needsExitRef.current = null;
        cancelDwell();
        return;
      }
      if (needsExitRef.current === zone || Date.now() < cooldownUntilRef.current) {
        cancelDwell();
        return;
      }
      setEdgeDwell((prev) => (prev === zone ? prev : zone));
      if (dwellTimerRef.current === null) {
        const targetZone = zone;
        dwellTimerRef.current = window.setTimeout(() => {
          dwellTimerRef.current = null;
          cooldownUntilRef.current = Date.now() + COOLDOWN_MS;
          needsExitRef.current = targetZone;
          setEdgeDwell(null);
          onEdgeNavigateRef.current?.(targetZone === "left" ? -1 : 1);
        }, DWELL_MS);
      }
    };

    const onPointerLeave = () => {
      needsExitRef.current = null;
      cancelDwell();
    };

    sheetEl.addEventListener("pointermove", onPointerMove);
    sheetEl.addEventListener("pointerleave", onPointerLeave);
    sheetEl.addEventListener("pointerdown", cancelDwell);
    window.addEventListener("resize", invalidateRect, { passive: true });
    window.addEventListener("scroll", invalidateRect, { capture: true, passive: true });
    return () => {
      cancelDwell();
      ro?.disconnect();
      sheetEl.removeEventListener("pointermove", onPointerMove);
      sheetEl.removeEventListener("pointerleave", onPointerLeave);
      sheetEl.removeEventListener("pointerdown", cancelDwell);
      window.removeEventListener("resize", invalidateRect);
      window.removeEventListener("scroll", invalidateRect, true);
    };
  }, [sheetRef]);

  return edgeDwell;
}
