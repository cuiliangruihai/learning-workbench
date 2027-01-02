import { useCallback, useEffect, useState } from "react";
import type {
  InkBarrelAction,
  InkPenOnlyMode,
  InkPortraitRotation,
  InkStabilizerLevel,
} from "@workbench/ink-kit";
import { serviceOrigin } from "@/contracts/serviceOrigin";

export interface BookTabletPrefs {
  penOnlyMode: InkPenOnlyMode;
  barrelAction: InkBarrelAction;
  stabilizer: InkStabilizerLevel;
  otdAutoLock: boolean;
  otdOffsetY: number;
  otdAspectLock: boolean;
  secondaryBarrelMode: "radial" | "undo";
  rotation: 0 | 90 | 270;
}

const ASPECT_LOCK_KEY = "pw:otd-aspect-lock";
const PEN_BTN2_KEY = "pw:pen-btn2-mode";
const PDF_ROTATION_KEY = "myworld:pdf-tablet-rotation:v1";

function loadAspectLock(): boolean {
  try {
    const saved = window.localStorage?.getItem(ASPECT_LOCK_KEY);
    return saved === null ? true : saved === "1";
  } catch {
    return true;
  }
}

function loadSecondaryBarrelMode(): "radial" | "undo" {
  try {
    return window.localStorage?.getItem(PEN_BTN2_KEY) === "undo" ? "undo" : "radial";
  } catch {
    return "radial";
  }
}

function loadSavedRotation(): 0 | 90 | 270 | null {
  try {
    const saved = window.localStorage?.getItem(PDF_ROTATION_KEY);
    if (saved === "0") return 0;
    if (saved === "90") return 90;
    if (saved === "270") return 270;
  } catch {
    // Ignore storage errors.
  }
  return null;
}

function resolvePortraitRotation(portraitRotation?: InkPortraitRotation): 90 | 270 {
  return portraitRotation === 270 ? 270 : 90;
}

interface RemotePracticeSettings {
  penOnlyMode?: unknown;
  barrelAction?: unknown;
  inkStabilizer?: unknown;
  otdAutoLock?: unknown;
  otdOffsetY?: unknown;
  tabletOrientation?: unknown;
  tabletPortraitRotation?: unknown;
}

/**
 * Loads the same tablet ergonomics configured in math practice (`MathInkBoard`)
 * so PDF annotation and scratchpad behave identically across the workbench.
 * Defaults to vertical portrait orientation (90°) so the tall PDF side scratchpad
 * maps 100% of the visible column without dead margins.
 */
export function useBookTabletPrefs() {
  const [prefs, setPrefs] = useState<BookTabletPrefs>(() => ({
    penOnlyMode: "auto",
    barrelAction: "eraser",
    stabilizer: "smooth",
    otdAutoLock: true,
    otdOffsetY: 0,
    otdAspectLock: loadAspectLock(),
    secondaryBarrelMode: loadSecondaryBarrelMode(),
    rotation: loadSavedRotation() ?? 90,
  }));

  useEffect(() => {
    let cancelled = false;
    void fetch(`${serviceOrigin}/api/practice/bootstrap?source=real&summary=1`)
      .then((res) => (res.ok ? res.json() : null))
      .then((payload: { state?: { settings?: RemotePracticeSettings } } | null) => {
        if (cancelled) return;
        const s = payload?.state?.settings;
        if (!s || typeof s !== "object") return;
        const hasLocalRotation = loadSavedRotation() !== null;
        setPrefs((prev) => ({
          ...prev,
          penOnlyMode:
            s.penOnlyMode === "pen-only" || s.penOnlyMode === "all" || s.penOnlyMode === "auto"
              ? s.penOnlyMode
              : prev.penOnlyMode,
          barrelAction:
            s.barrelAction === "pan" || s.barrelAction === "eraser"
              ? s.barrelAction
              : prev.barrelAction,
          stabilizer:
            s.inkStabilizer === "off" || s.inkStabilizer === "light" || s.inkStabilizer === "smooth"
              ? s.inkStabilizer
              : prev.stabilizer,
          otdAutoLock: typeof s.otdAutoLock === "boolean" ? s.otdAutoLock : prev.otdAutoLock,
          otdOffsetY:
            typeof s.otdOffsetY === "number" && Number.isFinite(s.otdOffsetY)
              ? Math.round(Math.min(80, Math.max(-80, s.otdOffsetY)))
              : prev.otdOffsetY,
          // Keep portrait as default for the side scratchpad unless the user explicitly chose otherwise.
          rotation: hasLocalRotation
            ? prev.rotation
            : resolvePortraitRotation(s.tabletPortraitRotation === 270 ? 270 : 90),
        }));
      })
      .catch(() => {
        // Ignore when practice API is unavailable; keep defaults.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const toggleOtdAutoLock = useCallback(() => {
    setPrefs((prev) => ({ ...prev, otdAutoLock: !prev.otdAutoLock }));
  }, []);

  const cycleRotation = useCallback(() => {
    setPrefs((prev) => {
      const next: 0 | 90 | 270 = prev.rotation === 90 ? 270 : prev.rotation === 270 ? 0 : 90;
      try {
        window.localStorage?.setItem(PDF_ROTATION_KEY, String(next));
      } catch {
        // Ignore storage errors.
      }
      return { ...prev, rotation: next };
    });
  }, []);

  return { prefs, toggleOtdAutoLock, cycleRotation };
}
