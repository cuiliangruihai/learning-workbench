/**
 * Shared contract for the pen-tablet ink engine.
 * Strokes store semantic color roles (never theme-locked hex) so documents stay readable in light and dark themes.
 */

export type InkTool =
  'pen' | 'highlighter' | 'eraser-stroke' | 'eraser-split' | 'select';
export type InkColorRole = 'ink' | 'blue' | 'accent' | 'highlight';
export type InkPaperTemplate = 'dot' | 'grid' | 'ruled' | 'blank';
export type InkPageRole = 'scratch' | 'solution' | 'review';
export type InkPenOnlyMode = 'auto' | 'pen-only' | 'all';
export type InkBarrelAction = 'eraser' | 'pan';
export type InkStabilizerLevel = 'off' | 'light' | 'smooth';
export type InkSheetMode = 'fit' | 'physical';
export type InkTabletOrientation = 'portrait' | 'landscape';
export type InkPortraitRotation = 90 | 270;
export type InkTheme = 'light' | 'dark';

export interface InkStroke {
  id: string;
  tool: 'pen' | 'highlighter';
  color: InkColorRole;
  /** Nominal nib diameter in world px at full pressure. */
  width: number;
  /** Flat quantized `[x, y, p, x, y, p, ...]`; x/y to 0.1px, p to 0.001. */
  points: number[];
  /** `[minX, minY, maxX, maxY]` including the stroke radius. */
  bbox: [number, number, number, number];
  createdAt: number;
}

export interface InkTextItem {
  id: string;
  text: string;
  /** Top-left world coordinate. */
  x: number;
  y: number;
  /** Font size in world px. */
  fontSize: number;
  /** Maximum wrapping width in world px. */
  maxWidth: number;
  color: InkColorRole;
  /** `[minX, minY, maxX, maxY]` in world px. */
  bbox: [number, number, number, number];
  createdAt: number;
}

export interface InkImageItem {
  id: string;
  /** Base64 raster data URL (`data:image/png|jpeg|webp|gif;base64,...`). */
  src: string;
  /** Top-left world coordinate. */
  x: number;
  y: number;
  /** Rendered size in world px. */
  width: number;
  height: number;
  /** Natural image pixel dimensions. */
  naturalWidth: number;
  naturalHeight: number;
  /** `[minX, minY, maxX, maxY]` in world px. */
  bbox: [number, number, number, number];
  createdAt: number;
}

export interface InkPage {
  id: string;
  role: InkPageRole;
  label: string;
  paper: InkPaperTemplate;
  width: number;
  height: number;
  strokes: InkStroke[];
  texts?: InkTextItem[];
  images?: InkImageItem[];
}

export interface InkDocumentV1 {
  version: 1;
  activePageId: string;
  pages: InkPage[];
  updatedAt: string;
}

export interface InkEngineState {
  tool: InkTool;
  color: InkColorRole;
  penWidth: number;
  paper: InkPaperTemplate;
  penOnlyMode: InkPenOnlyMode;
  barrelAction: InkBarrelAction;
  stabilizer: InkStabilizerLevel;
  canvasLocked: boolean;
  singlePage: boolean;
  detectedStylus: boolean;
  zoom: number;
  panX: number;
  panY: number;
  canUndo: boolean;
  canRedo: boolean;
  activePageId: string;
  pages: Array<{
    id: string;
    role: InkPageRole;
    label: string;
    strokeCount: number;
  }>;
  totalStrokes: number;
  totalTexts: number;
  totalImages: number;
  selectionCount: number;
  /** CSS-pixel bounding box of the active idle selection relative to the container, or null while dragging/empty. */
  selectionScreenRect: {
    x: number;
    y: number;
    width: number;
    height: number;
  } | null;
  isDirty: boolean;
  activeModifier: 'none' | 'pan' | 'eraser' | 'ruler';
}

import type { InkPalette } from './palette';

export interface InkEngineOptions {
  theme?: InkTheme;
  /** Optional per-theme palette overrides (e.g. matching a host surface background seamlessly). */
  palettes?: Partial<Record<InkTheme, Partial<InkPalette>>>;
  /** Override whether the dashed page-extension fold line is rendered. */
  showExtensionCue?: boolean;
  initialTool?: InkTool;
  initialColor?: InkColorRole;
  initialPenWidth?: number;
  defaultPaper?: InkPaperTemplate;
  penOnlyMode?: InkPenOnlyMode;
  barrelAction?: InkBarrelAction;
  /** Require primary/tip contact (buttons & 1) before barrel-button erasing takes effect. */
  requireTipContactForBarrelEraser?: boolean;
  /** Pause briefly while drawing to snap lines, circles, ellipses, rectangles, and triangles. Defaults to true. */
  quickShape?: boolean;
  stabilizer?: InkStabilizerLevel;
  canvasLocked?: boolean;
  singlePage?: boolean;
  fitToPage?: boolean;
  fullBleed?: boolean;
  pageWidth?: number;
  pageHeight?: number;
  onStateChange?: (state: InkEngineState) => void;
  onDocumentChange?: (doc: InkDocumentV1) => void;
  onSecondaryBarrel?: (event: {
    phase: 'down' | 'move' | 'up' | 'cancel';
    cssX: number;
    cssY: number;
  }) => void;
}
