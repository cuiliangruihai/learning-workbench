import type { InkColorRole, InkTheme } from './types';

export interface InkPalette {
  paper: string;
  desk: string;
  paperBorder: string;
  guides: string;
  ink: string;
  blue: string;
  accent: string;
  highlight: string;
  /** Overlay color for strokes targeted by the stroke eraser. */
  eraserPreview: string;
  /** Subtle cue marking where the paper will extend. */
  extensionCue: string;
}

export const INK_PALETTES: Readonly<Record<InkTheme, Readonly<InkPalette>>> = {
  light: {
    paper: '#FAF8F3',
    desk: '#ECE8DF',
    paperBorder: 'rgba(35,34,31,0.14)',
    guides: '#DDD7C9',
    ink: '#23221F',
    blue: '#1E56A0',
    accent: '#C44525',
    highlight: 'rgba(235,189,52,0.32)',
    eraserPreview: 'rgba(214,48,49,0.55)',
    extensionCue: 'rgba(35,34,31,0.16)',
  },
  dark: {
    paper: '#1D1F1E',
    desk: '#141615',
    paperBorder: 'rgba(236,234,226,0.14)',
    guides: '#303431',
    ink: '#ECEAE2',
    blue: '#6AA6F8',
    accent: '#F07855',
    highlight: 'rgba(245,200,66,0.24)',
    eraserPreview: 'rgba(255,107,107,0.6)',
    extensionCue: 'rgba(236,234,226,0.18)',
  },
};

export function getInkPalette(theme: InkTheme): Readonly<InkPalette> {
  return INK_PALETTES[theme] ?? INK_PALETTES.light;
}

export function resolveInkPalette(
  theme: InkTheme,
  override?: Partial<InkPalette>,
): InkPalette {
  const base = getInkPalette(theme);
  return override ? { ...base, ...override } : { ...base };
}

export function resolveInkColor(role: InkColorRole, theme: InkTheme): string {
  const palette = getInkPalette(theme);
  return palette[role] ?? palette.ink;
}
