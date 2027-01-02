import { BoxSelect, Eraser, Highlighter, Plus, Redo2, Undo2 } from "lucide-react";
import type { InkColorRole, InkEngineState } from "@/practice/ink";
import {
  RadialMenu,
  sectorIndexFromDelta as baseSectorIndexFromDelta,
  type RadialMenuItem,
} from "@workbench/ink-kit/radial";
import "@workbench/ink-kit/radial.css";

export type RadialActionId =
  | "preset-1"
  | "preset-2"
  | "preset-3"
  | "preset-4"
  | "eraser"
  | "select"
  | "add-page"
  | "redo"
  | "undo";

export interface RadialSectorSpec {
  id: RadialActionId;
  label: string;
  swatchLight?: string;
  swatchDark?: string;
  presetKey?: "1" | "2" | "3" | "4";
  color?: InkColorRole;
  tool?: "pen" | "highlighter";
}

export const RADIAL_SECTORS: readonly RadialSectorSpec[] = [
  {
    id: "preset-1",
    label: "墨黑",
    swatchLight: "#23221F",
    swatchDark: "#ECEAE2",
    presetKey: "1",
    color: "ink",
    tool: "pen",
  },
  {
    id: "preset-2",
    label: "推演蓝",
    swatchLight: "#1E56A0",
    swatchDark: "#6AA6F8",
    presetKey: "2",
    color: "blue",
    tool: "pen",
  },
  {
    id: "preset-3",
    label: "批注红",
    swatchLight: "#C44525",
    swatchDark: "#F07855",
    presetKey: "3",
    color: "accent",
    tool: "pen",
  },
  {
    id: "preset-4",
    label: "荧光笔",
    swatchLight: "#EBBD34",
    swatchDark: "#F5C842",
    presetKey: "4",
    color: "highlight",
    tool: "highlighter",
  },
  { id: "eraser", label: "橡皮" },
  { id: "select", label: "框选" },
  { id: "add-page", label: "加页" },
  { id: "redo", label: "重做" },
  { id: "undo", label: "撤销" },
];

export const RADIAL_OUTER_RADIUS = 96;
export const RADIAL_INNER_RADIUS = 34;
export const RADIAL_ICON_RADIUS = 65;
export const RADIAL_DEADZONE_RADIUS = 24;

/** Maps a pointer delta (dx, dy) from the ring center to sector index 0..8, or null in dead zone. */
export function sectorIndexFromDelta(dx: number, dy: number): number | null {
  return baseSectorIndexFromDelta(dx, dy, RADIAL_SECTORS.length, RADIAL_DEADZONE_RADIUS);
}

export interface PenRadialPaletteProps {
  x: number;
  y: number;
  mode: "holding" | "pinned";
  hoveredIndex: number | null;
  theme: "light" | "dark";
  engineState: InkEngineState;
  isEraserActive: boolean;
  onHoverChange: (index: number | null) => void;
  onSelect: (actionId: RadialActionId) => void;
  onClose: () => void;
}

export function PenRadialPalette({
  x,
  y,
  mode,
  hoveredIndex,
  theme,
  engineState,
  isEraserActive,
  onHoverChange,
  onSelect,
  onClose,
}: PenRadialPaletteProps) {
  const items: RadialMenuItem[] = RADIAL_SECTORS.map((sector) => {
    const disabled =
      (sector.id === "undo" && !engineState.canUndo) ||
      (sector.id === "redo" && !engineState.canRedo);
    const active =
      sector.id === "eraser"
        ? isEraserActive
        : sector.id === "select"
          ? engineState.tool === "select"
          : Boolean(
              sector.tool &&
              sector.color &&
              engineState.tool === sector.tool &&
              engineState.color === sector.color,
            );
    const swatch = theme === "dark" ? sector.swatchDark : sector.swatchLight;
    const icon = swatch ? (
      sector.tool === "highlighter" ? (
        <Highlighter size={11} />
      ) : null
    ) : sector.id === "eraser" ? (
      <Eraser size={16} />
    ) : sector.id === "select" ? (
      <BoxSelect size={15} />
    ) : sector.id === "add-page" ? (
      <Plus size={17} />
    ) : sector.id === "redo" ? (
      <Redo2 size={15} />
    ) : (
      <Undo2 size={15} />
    );

    return {
      id: sector.id,
      label: sector.label,
      swatch,
      isHighlighter: sector.tool === "highlighter",
      icon,
      disabled,
      active,
    };
  });

  return (
    <RadialMenu
      x={x}
      y={y}
      mode={mode}
      hoveredIndex={hoveredIndex}
      items={items}
      outerRadius={RADIAL_OUTER_RADIUS}
      innerRadius={RADIAL_INNER_RADIUS}
      slotRadius={RADIAL_ICON_RADIUS}
      deadzoneRadius={RADIAL_DEADZONE_RADIUS}
      ariaLabel="笔尖快捷轮盘"
      closeAriaLabel="关闭笔尖快捷轮盘"
      testId="ink-radial-menu"
      onHoverChange={onHoverChange}
      onSelect={(id) => onSelect(id as RadialActionId)}
      onClose={onClose}
    />
  );
}
