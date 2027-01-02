import React from "react";
import { BoxSelect, Eraser, Highlighter, Plus, Redo2, Undo2 } from "lucide-react";
import type { InkColorRole, InkTheme } from "@workbench/ink-kit";
import {
  RadialMenu,
  sectorIndexFromDelta as baseSectorIndexFromDelta,
  type RadialMenuItem,
} from "@workbench/ink-kit/radial";
import "@workbench/ink-kit/radial.css";

export type BookRadialActionId =
  "ink" | "blue" | "accent" | "highlight" | "eraser" | "select" | "add-page" | "redo" | "undo";

interface SectorSpec {
  id: BookRadialActionId;
  label: string;
  swatchLight?: string;
  swatchDark?: string;
  color?: InkColorRole;
  tool?: "pen" | "highlighter";
}

export const BOOK_RADIAL_SECTORS: readonly SectorSpec[] = [
  {
    id: "ink",
    label: "墨黑",
    swatchLight: "#23221F",
    swatchDark: "#ECEAE2",
    color: "ink",
    tool: "pen",
  },
  {
    id: "blue",
    label: "推演蓝",
    swatchLight: "#1E56A0",
    swatchDark: "#6AA6F8",
    color: "blue",
    tool: "pen",
  },
  {
    id: "accent",
    label: "批注红",
    swatchLight: "#C44525",
    swatchDark: "#F07855",
    color: "accent",
    tool: "pen",
  },
  {
    id: "highlight",
    label: "荧光笔",
    swatchLight: "#EBBD34",
    swatchDark: "#F5C842",
    color: "highlight",
    tool: "highlighter",
  },
  { id: "eraser", label: "橡皮" },
  { id: "select", label: "框选" },
  { id: "add-page", label: "加页" },
  { id: "redo", label: "重做" },
  { id: "undo", label: "撤销" },
];

export const BOOK_RADIAL_OUTER_RADIUS = 96;
const BOOK_RADIAL_INNER_RADIUS = 34;
const BOOK_RADIAL_ICON_RADIUS = 65;
const BOOK_RADIAL_DEADZONE_RADIUS = 24;

export function bookRadialSectorFromDelta(dx: number, dy: number): number | null {
  return baseSectorIndexFromDelta(dx, dy, BOOK_RADIAL_SECTORS.length, BOOK_RADIAL_DEADZONE_RADIUS);
}

export interface BookRadialPaletteProps {
  x: number;
  y: number;
  mode: "holding" | "pinned";
  hoveredIndex: number | null;
  theme: InkTheme;
  activeTool: "pen" | "highlighter" | "eraser" | "select";
  activeColor: InkColorRole;
  canUndo: boolean;
  canRedo: boolean;
  allowAddPage: boolean;
  addPageLabel?: string;
  onHoverChange: (index: number | null) => void;
  onSelect: (actionId: BookRadialActionId) => void;
  onClose: () => void;
}

export const BookRadialPalette: React.FC<BookRadialPaletteProps> = ({
  x,
  y,
  mode,
  hoveredIndex,
  theme,
  activeTool,
  activeColor,
  canUndo,
  canRedo,
  allowAddPage,
  addPageLabel = "加页",
  onHoverChange,
  onSelect,
  onClose,
}) => {
  const items: RadialMenuItem[] = BOOK_RADIAL_SECTORS.map((sector) => {
    const disabled =
      (sector.id === "undo" && !canUndo) ||
      (sector.id === "redo" && !canRedo) ||
      (sector.id === "add-page" && !allowAddPage);
    const active =
      sector.id === "eraser"
        ? activeTool === "eraser"
        : sector.id === "select"
          ? activeTool === "select"
          : Boolean(
              sector.tool &&
              sector.color &&
              activeTool === sector.tool &&
              activeColor === sector.color,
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
      label: sector.id === "add-page" ? addPageLabel : sector.label,
      swatch,
      isHighlighter: sector.tool === "highlighter",
      icon,
      active,
      disabled,
    };
  });

  return (
    <RadialMenu
      x={x}
      y={y}
      mode={mode}
      hoveredIndex={hoveredIndex}
      items={items}
      outerRadius={BOOK_RADIAL_OUTER_RADIUS}
      innerRadius={BOOK_RADIAL_INNER_RADIUS}
      slotRadius={BOOK_RADIAL_ICON_RADIUS}
      deadzoneRadius={BOOK_RADIAL_DEADZONE_RADIUS}
      ariaLabel="笔尖快捷轮盘"
      closeAriaLabel="关闭笔尖快捷轮盘"
      testId="ink-radial-menu"
      onHoverChange={onHoverChange}
      onSelect={(id) => onSelect(id as BookRadialActionId)}
      onClose={onClose}
    />
  );
};
