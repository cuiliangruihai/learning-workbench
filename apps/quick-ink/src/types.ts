import type { InkPaperTemplate, InkStabilizerLevel } from '@workbench/ink-kit';

export type QuickInkActionId =
  | 'copy-image-hide'
  | 'copy-image'
  | 'copy-image-clear-hide'
  | 'copy-image-transparent'
  | 'ocr-copy'
  | 'ocr-copy-hide'
  | 'save-png'
  | 'pen-ink'
  | 'pen-blue'
  | 'pen-red'
  | 'pen-highlight'
  | 'eraser'
  | 'undo'
  | 'redo'
  | 'clear'
  | 'toggle-paper'
  | 'toggle-tablet-lock'
  | 'screen-annotate'
  | 'toggle-screen-underlay'
  | 'hide';

export type RadialSlotCount = 4 | 6 | 8;

export interface HotkeySpec {
  /** Carbon virtual keyCode (e.g. 49 = Space, 2 = D). */
  keyCode: number;
  /** Modifier flags: shift=512, cmd=256, option=2048, control=4096 (Carbon masks). */
  modifiers: number;
  /** Human-readable display label (e.g. "⌃⌥ D"). */
  label: string;
}

export interface QuickInkConfig {
  version: 1;
  theme: 'system' | 'light' | 'dark';
  paper: InkPaperTemplate;
  stabilizer: InkStabilizerLevel;
  copyBackground: 'transparent' | 'paper';
  radialSlotCount: RadialSlotCount;
  radialSlots: QuickInkActionId[];
  hotkey: HotkeySpec;
  tabletAutoLock: boolean;
  tabletRotation: 0 | 90 | 270;
  tabletAspectLock: boolean;
  launchAtLogin: boolean;
}

export interface NativeTabletStatus {
  available: boolean;
  locked: boolean;
  backend: 'otd' | 'bluetooth' | null;
  deviceName: string | null;
  error: string | null;
}

export interface NativeOcrResult {
  text: string;
  candidates: string[];
  confidence: number;
  latencyMs: number;
}

export interface ScreenCaptureResult {
  dataUrl: string;
  /** Logical screen width in CSS points matching the fullscreen panel frame. */
  width: number;
  /** Logical screen height in CSS points matching the fullscreen panel frame. */
  height: number;
  pixelWidth: number;
  pixelHeight: number;
  /** Hardware notch / top safe-area inset in CSS points (0 on non-notched displays). */
  topInset?: number;
}
