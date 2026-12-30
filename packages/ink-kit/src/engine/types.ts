/**
 * Shared contract for the pen-tablet ink engine.
 * Strokes store semantic color roles (never theme-locked hex) so documents stay readable in light and dark themes.
 */

export type InkTool = 'pen' | 'highlighter' | 'eraser-stroke' | 'eraser-split';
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

export interface InkPage {
  id: string;
  role: InkPageRole;
  label: string;
  paper: InkPaperTemplate;
  width: number;
  height: number;
  strokes: InkStroke[];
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
  isDirty: boolean;
  activeModifier: 'none' | 'pan' | 'eraser' | 'ruler';
}

export interface InkEngineOptions {
  theme?: InkTheme;
  initialTool?: InkTool;
  initialColor?: InkColorRole;
  initialPenWidth?: number;
  defaultPaper?: InkPaperTemplate;
  penOnlyMode?: InkPenOnlyMode;
  barrelAction?: InkBarrelAction;
  /** Require primary/tip contact (buttons & 1) before barrel-button erasing takes effect. */
  requireTipContactForBarrelEraser?: boolean;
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
