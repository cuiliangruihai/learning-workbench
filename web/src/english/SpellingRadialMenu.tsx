import React from "react";
import { ArrowRight, Check, Eye, HelpCircle, Trash2, Undo2, Volume2 } from "lucide-react";
import {
  RadialMenu,
  sectorIndexFromDelta as baseSectorIndexFromDelta,
  type RadialMenuItem,
} from "@workbench/ink-kit/radial";
import "@workbench/ink-kit/radial.css";

export type SpellingRadialActionId =
  "submit" | "next" | "clear" | "skip" | "ghost" | "audio" | "undo";

export interface SpellingRadialSector {
  id: SpellingRadialActionId;
  label: string;
  angleDeg: number;
  disabled?: boolean;
  tone?: "accent" | "muted";
}

export const SPELLING_RADIAL_OUTER_RADIUS = 80;
export const SPELLING_RADIAL_INNER_RADIUS = 27;
export const SPELLING_RADIAL_SLOT_RADIUS = 53.5;
export const SPELLING_RADIAL_DEADZONE = 20;

/** Maps pointer delta (dx, dy) from ring center to cardinal sector 0..3 (Up/Right/Down/Left), or null in deadzone. */
export function spellingSectorFromDelta(dx: number, dy: number): number | null {
  return baseSectorIndexFromDelta(dx, dy, 4, SPELLING_RADIAL_DEADZONE);
}

function renderSectorIcon(id: SpellingRadialActionId) {
  switch (id) {
    case "submit":
      return <Check size={15} aria-hidden="true" />;
    case "next":
      return <ArrowRight size={15} aria-hidden="true" />;
    case "clear":
      return <Trash2 size={14} aria-hidden="true" />;
    case "skip":
      return <HelpCircle size={14} aria-hidden="true" />;
    case "ghost":
      return <Eye size={14} aria-hidden="true" />;
    case "audio":
      return <Volume2 size={14} aria-hidden="true" />;
    case "undo":
      return <Undo2 size={14} aria-hidden="true" />;
  }
}

export interface SpellingRadialMenuProps {
  x: number;
  y: number;
  mode: "holding" | "pinned";
  hoveredIndex: number | null;
  sectors: readonly [
    SpellingRadialSector,
    SpellingRadialSector,
    SpellingRadialSector,
    SpellingRadialSector,
  ];
  onHoverChange: (index: number | null) => void;
  onSelect: (actionId: SpellingRadialActionId) => void;
  onClose: () => void;
}

export const SpellingRadialMenu: React.FC<SpellingRadialMenuProps> = ({
  x,
  y,
  mode,
  hoveredIndex,
  sectors,
  onHoverChange,
  onSelect,
  onClose,
}) => {
  const items: RadialMenuItem[] = sectors.map((sector) => ({
    id: sector.id,
    label: sector.label,
    angleDeg: sector.angleDeg,
    disabled: sector.disabled,
    tone: sector.tone,
    icon: renderSectorIcon(sector.id),
    showSlotLabel: true,
  }));

  return (
    <RadialMenu
      x={x}
      y={y}
      mode={mode}
      hoveredIndex={hoveredIndex}
      items={items}
      outerRadius={SPELLING_RADIAL_OUTER_RADIUS}
      innerRadius={SPELLING_RADIAL_INNER_RADIUS}
      slotRadius={SPELLING_RADIAL_SLOT_RADIUS}
      deadzoneRadius={SPELLING_RADIAL_DEADZONE}
      ariaLabel="拼写快捷轮盘"
      closeAriaLabel="关闭拼写快捷轮盘"
      testId="eng-radial-menu"
      onHoverChange={onHoverChange}
      onSelect={(id) => onSelect(id as SpellingRadialActionId)}
      onClose={onClose}
    />
  );
};
