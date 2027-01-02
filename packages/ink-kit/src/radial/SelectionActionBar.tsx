import { Copy, Minus, Plus, Trash2 } from 'lucide-react';
import type { InkColorRole, InkTheme } from '../engine/types';

export interface SelectionActionBarProps {
  rect: { x: number; y: number; width: number; height: number };
  containerWidth: number;
  containerHeight: number;
  safeTop?: number;
  theme: InkTheme;
  onScale: (factor: number) => void;
  onRecolor: (color: InkColorRole) => void;
  onDuplicate: () => void;
  onDelete: () => void;
}

const SWATCHES: readonly {
  role: InkColorRole;
  label: string;
  light: string;
  dark: string;
}[] = [
  { role: 'ink', label: '墨黑', light: '#23221F', dark: '#ECEAE2' },
  { role: 'blue', label: '推演蓝', light: '#1E56A0', dark: '#6AA6F8' },
  { role: 'accent', label: '批注红', light: '#C44525', dark: '#F07855' },
];

/** Contextual floating toolbar for an active box selection (resize, recolor, duplicate, delete). */
export function SelectionActionBar({
  rect,
  containerWidth,
  containerHeight,
  safeTop = 10,
  theme,
  onScale,
  onRecolor,
  onDuplicate,
  onDelete,
}: SelectionActionBarProps) {
  const barWidth = 222;
  const barHeight = 34;
  const gap = 14;
  const half = barWidth * 0.5;
  const rawCenterX = rect.x + rect.width * 0.5;
  const left = Math.max(
    half + 8,
    Math.min(Math.max(half + 8, containerWidth - half - 8), rawCenterX),
  );
  const aboveY = rect.y - barHeight - gap;
  const belowY = rect.y + rect.height + gap;
  const top =
    aboveY >= safeTop
      ? aboveY
      : Math.min(Math.max(safeTop, containerHeight - barHeight - 8), belowY);

  return (
    <div
      className="ink-selection-bar"
      data-testid="ink-selection-bar"
      role="toolbar"
      aria-label="选区操作"
      style={{ left: `${Math.round(left)}px`, top: `${Math.round(top)}px` }}
      onPointerDown={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        className="ink-sel-btn"
        aria-label="缩小"
        title="缩小（-）"
        onClick={() => onScale(0.86)}
      >
        <Minus size={14} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="ink-sel-btn"
        aria-label="放大"
        title="放大（+）"
        onClick={() => onScale(1.16)}
      >
        <Plus size={14} aria-hidden="true" />
      </button>

      <span className="ink-sel-sep" aria-hidden="true" />

      {SWATCHES.map((swatch) => (
        <button
          key={swatch.role}
          type="button"
          className="ink-sel-btn ink-sel-swatch-btn"
          aria-label={`改为${swatch.label}`}
          title={swatch.label}
          onClick={() => onRecolor(swatch.role)}
        >
          <span
            className="ink-sel-dot"
            style={{
              backgroundColor: theme === 'dark' ? swatch.dark : swatch.light,
            }}
          />
        </button>
      ))}

      <span className="ink-sel-sep" aria-hidden="true" />

      <button
        type="button"
        className="ink-sel-btn"
        aria-label="复制一份"
        title="复制一份（⌘D）"
        onClick={onDuplicate}
      >
        <Copy size={13} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="ink-sel-btn is-danger"
        aria-label="删除选区"
        title="删除选区（Backspace）"
        onClick={onDelete}
      >
        <Trash2 size={13} aria-hidden="true" />
      </button>
    </div>
  );
}
