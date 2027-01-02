import { useEffect, useEffectEvent, type RefObject } from "react";
import type { InkEngine, InkTool } from "../ink";
import { hasCommandModifier, isEditing } from "../shortcuts";

const ERASER_TAP_MS = 150;
export const ZOOM_IN = 1.15;
export const ZOOM_OUT = 0.87;

export function isEraser(tool: InkTool) {
  return tool === "eraser-stroke" || tool === "eraser-split";
}

interface InkShortcuts {
  enabled: boolean;
  questionId: string;
  engineRef: RefObject<InkEngine | null>;
  stageRef: RefObject<HTMLElement | null>;
  applyPreset: (key: string) => boolean;
  toggleEraser: () => void;
  toggleEraserKind: () => void;
  toggleOtdAutoLock: () => void;
}

export function useInkShortcuts({
  enabled,
  questionId,
  engineRef,
  stageRef,
  applyPreset,
  toggleEraser,
  toggleEraserKind,
  toggleOtdAutoLock,
}: InkShortcuts) {
  const toggleLock = useEffectEvent(toggleOtdAutoLock);

  useEffect(() => {
    const stage = stageRef.current;
    if (!enabled || !stage) return;

    // 按键状态只跟随当前题。展开提示、切换侧栏等重新渲染不应中断按住的工具。
    let eraserDownAt: number | null = null;

    function releaseTools() {
      eraserDownAt = null;
      const engine = engineRef.current;
      engine?.setSpringPan(false);
      engine?.setRulerMode(false);
      engine?.setSpringEraser(false);
    }

    function onPointerDown() {
      // 落过笔即为临时擦除，松开 E 时不再切换常驻工具。
      eraserDownAt = null;
    }

    function onKeyDown(event: KeyboardEvent) {
      const engine = engineRef.current;
      if (!engine || event.defaultPrevented || event.isComposing || isEditing(event.target)) return;

      const key = event.key.toLowerCase();
      if (event.key === "Shift") {
        if (!event.repeat) engine.setRulerMode(true);
        return;
      }
      if (event.code === "Space" || event.key === " ") {
        event.preventDefault();
        if (!event.repeat) engine.setSpringPan(true);
        return;
      }
      if (key === "z" && !event.altKey) {
        event.preventDefault();
        if (event.shiftKey) engine.redo();
        else engine.undo();
        return;
      }
      if (event.key === "Escape") {
        if (engine.getState().selectionCount > 0) {
          event.preventDefault();
          engine.clearSelection();
        }
        return;
      }
      if (event.key === "Backspace" || event.key === "Delete") {
        if (engine.deleteSelected() > 0) event.preventDefault();
        return;
      }
      if (hasCommandModifier(event)) {
        if (key === "d" && engine.getState().selectionCount > 0) {
          event.preventDefault();
          engine.duplicateSelected();
        }
        return;
      }

      switch (key) {
        case "e":
          if (!event.repeat) {
            eraserDownAt = performance.now();
            if (!isEraser(engine.getState().tool)) engine.setSpringEraser(true);
          }
          break;
        case "v":
          engine.setTool("select");
          break;
        case "x":
          toggleEraserKind();
          break;
        case "l":
          toggleLock();
          break;
        case "-":
        case "_":
          if (engine.getState().selectionCount > 0) engine.scaleSelected(0.86);
          else engine.zoomBy(ZOOM_OUT);
          break;
        case "=":
        case "+":
          if (engine.getState().selectionCount > 0) engine.scaleSelected(1.16);
          else engine.zoomBy(ZOOM_IN);
          break;
        case "0":
          engine.resetView();
          break;
        case "[":
          engine.adjustPenWidth(-0.5);
          break;
        case "]":
          engine.adjustPenWidth(0.5);
          break;
        case "pageup":
          engine.prevPage();
          break;
        case "pagedown":
          engine.nextPage();
          break;
        default:
          if (!applyPreset(key)) return;
      }
      event.preventDefault();
    }

    function onKeyUp(event: KeyboardEvent) {
      const engine = engineRef.current;
      if (!engine) return;
      if (event.code === "Space" || event.key === " ") {
        if (!isEditing(event.target)) event.preventDefault();
        engine.setSpringPan(false);
      } else if (event.key === "Shift") {
        engine.setRulerMode(false);
      } else if (event.key.toLowerCase() === "e") {
        engine.setSpringEraser(false);
        if (eraserDownAt !== null && performance.now() - eraserDownAt < ERASER_TAP_MS) {
          toggleEraser();
        }
        eraserDownAt = null;
      }
    }

    stage.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", releaseTools);
    return () => {
      releaseTools();
      stage.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", releaseTools);
    };
  }, [enabled, questionId, engineRef, stageRef, applyPreset, toggleEraser, toggleEraserKind]);
}
