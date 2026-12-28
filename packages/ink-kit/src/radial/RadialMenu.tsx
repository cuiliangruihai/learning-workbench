import type { CSSProperties, ReactNode } from 'react';
import { useEffect, useMemo, useRef } from 'react';
import { X } from 'lucide-react';
import {
  buildTopWedgePath,
  nextContinuousAngle,
  sectorAngleDeg,
  sectorIndexFromDelta,
} from './radialMath';

export interface RadialMenuItem {
  id: string;
  label: string;
  icon?: ReactNode;
  swatch?: string;
  isHighlighter?: boolean;
  angleDeg?: number;
  disabled?: boolean;
  active?: boolean;
  tone?: 'accent' | 'muted';
  showSlotLabel?: boolean;
}

export interface RadialMenuProps {
  x: number;
  y: number;
  mode: 'holding' | 'pinned';
  hoveredIndex: number | null;
  items: readonly RadialMenuItem[];
  outerRadius?: number;
  innerRadius?: number;
  slotRadius?: number;
  deadzoneRadius?: number;
  ariaLabel?: string;
  closeAriaLabel?: string;
  testId?: string;
  className?: string;
  onHoverChange: (index: number | null) => void;
  onSelect: (id: string, index: number) => void;
  onClose: () => void;
}

export function RadialMenu({
  x,
  y,
  mode,
  hoveredIndex,
  items,
  outerRadius = 92,
  innerRadius = 33,
  slotRadius = 62,
  deadzoneRadius = 24,
  ariaLabel = '快捷轮盘',
  closeAriaLabel = '关闭快捷轮盘',
  testId = 'ink-radial-menu',
  className = '',
  onHoverChange,
  onSelect,
  onClose,
}: RadialMenuProps) {
  const count = items.length;
  const continuousAngleRef = useRef(0);

  if (hoveredIndex !== null && count > 0) {
    const item = items[hoveredIndex];
    const targetDeg =
      item?.angleDeg !== undefined
        ? item.angleDeg + 90
        : (360 / count) * hoveredIndex;
    continuousAngleRef.current = nextContinuousAngle(
      continuousAngleRef.current,
      targetDeg,
    );
  }
  const wedgeAngle = continuousAngleRef.current;

  const wedgePath = useMemo(
    () =>
      buildTopWedgePath(
        outerRadius,
        outerRadius,
        innerRadius + 3,
        outerRadius - 4,
        Math.max(2, count),
        count <= 4 ? 8 : 4,
      ),
    [outerRadius, innerRadius, count],
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const hoveredItem =
    hoveredIndex !== null ? (items[hoveredIndex] ?? null) : null;
  const showWedge = hoveredItem !== null && !hoveredItem.disabled;
  const diameter = outerRadius * 2;
  const hubSize = innerRadius * 2;

  return (
    <div
      className={`ink-radial-backdrop ${mode === 'holding' ? 'is-holding' : 'is-pinned'} ${className}`.trim()}
      data-testid={testId}
      data-radial-mode={mode}
      onPointerDown={(e) => {
        if (mode === 'pinned' && e.target === e.currentTarget) {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div
        className="ink-radial-ring"
        style={{
          left: `${x}px`,
          top: `${y}px`,
          width: `${diameter}px`,
          height: `${diameter}px`,
        }}
        role="menu"
        aria-label={ariaLabel}
        onPointerMove={(e) => {
          if (mode !== 'pinned') return;
          const rect = e.currentTarget.getBoundingClientRect();
          const dx = e.clientX - (rect.left + rect.width / 2);
          const dy = e.clientY - (rect.top + rect.height / 2);
          onHoverChange(sectorIndexFromDelta(dx, dy, count, deadzoneRadius));
        }}
        onPointerLeave={() => {
          if (mode === 'pinned') onHoverChange(null);
        }}
      >
        <svg
          className="ink-radial-svg"
          viewBox={`0 0 ${diameter} ${diameter}`}
          width={diameter}
          height={diameter}
          aria-hidden="true"
        >
          <g
            className={`ink-radial-wedge ${showWedge ? 'is-visible' : ''}`}
            style={{
              transform: `rotate(${wedgeAngle}deg)`,
              transformOrigin: `${outerRadius}px ${outerRadius}px`,
            }}
          >
            <path d={wedgePath} />
          </g>
        </svg>

        {items.map((item, idx) => {
          const deg = item.angleDeg ?? sectorAngleDeg(idx, count);
          const rad = (deg * Math.PI) / 180;
          const ix = outerRadius + Math.cos(rad) * slotRadius;
          const iy = outerRadius + Math.sin(rad) * slotRadius;
          const hovered = hoveredIndex === idx;

          return (
            <button
              key={`${idx}-${item.id}`}
              type="button"
              role="menuitem"
              data-radial-action={item.id}
              aria-label={item.label}
              aria-pressed={item.active || undefined}
              disabled={item.disabled}
              className={`ink-radial-slot ${item.active ? 'is-active' : ''} ${
                hovered ? 'is-hovered' : ''
              } ${item.tone === 'accent' ? 'is-accent' : ''} ${
                item.showSlotLabel ? 'has-label' : ''
              }`}
              style={
                {
                  left: `${ix}px`,
                  top: `${iy}px`,
                  '--ink-slot-i': idx,
                } as CSSProperties
              }
              onClick={() => {
                if (!item.disabled) onSelect(item.id, idx);
              }}
            >
              {item.swatch ? (
                <span
                  className={`ink-radial-swatch ${item.isHighlighter ? 'is-highlighter' : ''}`}
                  style={{ backgroundColor: item.swatch }}
                >
                  {item.icon ?? null}
                </span>
              ) : (
                item.icon
              )}
              {item.showSlotLabel ? (
                <span className="ink-radial-slot-label">{item.label}</span>
              ) : null}
            </button>
          );
        })}

        <button
          type="button"
          className="ink-radial-hub"
          style={{ width: `${hubSize}px`, height: `${hubSize}px` }}
          aria-label={closeAriaLabel}
          onClick={onClose}
        >
          {hoveredItem && !hoveredItem.disabled ? (
            <span key={hoveredItem.id} className="ink-radial-hub-label">
              {hoveredItem.swatch ? (
                <span
                  className="ink-radial-hub-dot"
                  style={{ backgroundColor: hoveredItem.swatch }}
                />
              ) : null}
              <span>{hoveredItem.label}</span>
            </span>
          ) : (
            <X size={14} className="ink-radial-hub-close" aria-hidden="true" />
          )}
        </button>
      </div>
    </div>
  );
}
