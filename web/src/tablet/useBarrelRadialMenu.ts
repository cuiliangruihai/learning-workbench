import { useCallback, useRef, useState, type RefObject } from "react";

export interface SecondaryBarrelEvent {
  phase: "down" | "move" | "up" | "cancel";
  cssX: number;
  cssY: number;
}

export interface BarrelRadialMenuState {
  x: number;
  y: number;
  originX: number;
  originY: number;
  mode: "holding" | "pinned";
  hoveredIndex: number | null;
  openedAt: number;
}

export interface UseBarrelRadialMenuOptions {
  containerRef: RefObject<HTMLElement | null>;
  outerRadius: number;
  edgePadding?: number;
  fallbackSize?: { width: number; height: number };
  tapToPinThresholdMs?: number;
  sectorFromDelta: (dx: number, dy: number) => number | null;
  onPickSector: (index: number) => void;
  /**
   * Optional hook invoked on barrel press; return `true` to handle the press
   * immediately (e.g. direct undo mode) instead of opening the radial menu.
   */
  onInstantDown?: () => boolean;
}

export interface BarrelRadialMenuController {
  radialMenu: BarrelRadialMenuState | null;
  handleSecondaryBarrel: (ev: SecondaryBarrelEvent) => void;
  setHoveredIndex: (index: number | null) => void;
  close: () => void;
}

const DEFAULT_TAP_TO_PIN_MS = 420;

/**
 * Shared state machine for pen secondary-barrel radial menus:
 * - Hold & flick to execute a sector on release
 * - Quick tap (< 420ms) within the deadzone to pin the menu open
 * - Second tap while pinned dismisses the menu
 */
export function useBarrelRadialMenu({
  containerRef,
  outerRadius,
  edgePadding = 8,
  fallbackSize = { width: 600, height: 400 },
  tapToPinThresholdMs = DEFAULT_TAP_TO_PIN_MS,
  sectorFromDelta,
  onPickSector,
  onInstantDown,
}: UseBarrelRadialMenuOptions): BarrelRadialMenuController {
  const [radialMenu, setRadialMenuState] = useState<BarrelRadialMenuState | null>(null);
  const radialMenuRef = useRef(radialMenu);

  const setRadialMenu = useCallback(
    (
      next:
        | BarrelRadialMenuState
        | null
        | ((prev: BarrelRadialMenuState | null) => BarrelRadialMenuState | null),
    ) => {
      const resolved = typeof next === "function" ? next(radialMenuRef.current) : next;
      radialMenuRef.current = resolved;
      setRadialMenuState(resolved);
    },
    [],
  );

  const sectorFromDeltaRef = useRef(sectorFromDelta);
  sectorFromDeltaRef.current = sectorFromDelta;
  const onPickSectorRef = useRef(onPickSector);
  onPickSectorRef.current = onPickSector;
  const onInstantDownRef = useRef(onInstantDown);
  onInstantDownRef.current = onInstantDown;

  const close = useCallback(() => {
    setRadialMenu(null);
  }, [setRadialMenu]);

  const setHoveredIndex = useCallback(
    (index: number | null) => {
      setRadialMenu((prev) => (prev ? { ...prev, hoveredIndex: index } : null));
    },
    [setRadialMenu],
  );

  const handleSecondaryBarrel = useCallback(
    ({ phase, cssX, cssY }: SecondaryBarrelEvent) => {
      if (phase === "down" && onInstantDownRef.current?.()) {
        return;
      }
      if (phase === "down") {
        if (radialMenuRef.current?.mode === "pinned") {
          setRadialMenu(null);
          return;
        }
        const el = containerRef.current;
        const rect = el?.getBoundingClientRect();
        const maxW = el?.clientWidth || rect?.width || fallbackSize.width;
        const maxH = el?.clientHeight || rect?.height || fallbackSize.height;
        const pad = outerRadius + edgePadding;
        const clampedX = Math.max(pad, Math.min(Math.max(pad, maxW - pad), cssX));
        const clampedY = Math.max(pad, Math.min(Math.max(pad, maxH - pad), cssY));
        setRadialMenu({
          x: clampedX,
          y: clampedY,
          originX: cssX,
          originY: cssY,
          mode: "holding",
          hoveredIndex: null,
          openedAt: Date.now(),
        });
        return;
      }

      const active = radialMenuRef.current;
      if (!active || active.mode !== "holding") return;

      if (phase === "move") {
        const idx = sectorFromDeltaRef.current(cssX - active.originX, cssY - active.originY);
        if (idx !== active.hoveredIndex) {
          setRadialMenu((prev) =>
            prev && prev.mode === "holding" ? { ...prev, hoveredIndex: idx } : prev,
          );
        }
        return;
      }

      if (phase === "cancel") {
        setRadialMenu(null);
        return;
      }

      if (phase === "up") {
        const finalIdx = sectorFromDeltaRef.current(cssX - active.originX, cssY - active.originY);
        const pickIdx = finalIdx ?? active.hoveredIndex;
        if (pickIdx !== null) {
          setRadialMenu(null);
          onPickSectorRef.current(pickIdx);
        } else if (Date.now() - active.openedAt < tapToPinThresholdMs) {
          setRadialMenu((prev) => (prev ? { ...prev, mode: "pinned", hoveredIndex: null } : null));
        } else {
          setRadialMenu(null);
        }
      }
    },
    [
      containerRef,
      edgePadding,
      fallbackSize.height,
      fallbackSize.width,
      outerRadius,
      setRadialMenu,
      tapToPinThresholdMs,
    ],
  );

  return {
    radialMenu,
    handleSecondaryBarrel,
    setHoveredIndex,
    close,
  };
}
