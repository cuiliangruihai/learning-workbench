import React, { useCallback, useRef } from "react";
import { renderInkDocumentToCanvas, type InkDocumentV1 } from "@/practice/ink";
import type { DataSourceMode } from "../types";
import { resolveDocumentTheme } from "./InkSnapshotPreview";
import { MathInkBoard } from "./MathInkBoard";

interface SketchCanvasProps {
  initialDataUrl?: string;
  onChange: (dataUrl: string) => void;
  questionId?: string;
  source: DataSourceMode;
}

/**
 * Backward-compatible wrapper over `MathInkBoard` for legacy consumers.
 */
export const SketchCanvas: React.FC<SketchCanvasProps> = ({
  onChange,
  questionId = "legacy-sketch",
  source,
}) => {
  const exportTimerRef = useRef<number | null>(null);

  React.useEffect(() => {
    return () => {
      if (exportTimerRef.current !== null) {
        window.clearTimeout(exportTimerRef.current);
      }
    };
  }, []);

  const handleDocumentChange = useCallback(
    (doc: InkDocumentV1) => {
      if (exportTimerRef.current !== null) {
        window.clearTimeout(exportTimerRef.current);
      }
      exportTimerRef.current = window.setTimeout(() => {
        exportTimerRef.current = null;
        if (typeof document === "undefined") return;
        const offscreen = document.createElement("canvas");
        try {
          renderInkDocumentToCanvas(offscreen, doc, {
            theme: resolveDocumentTheme(),
            maxHeight: 680,
          });
          onChange(offscreen.toDataURL("image/png"));
        } catch {
          onChange("");
        }
      }, 250);
    },
    [onChange],
  );

  return (
    <div className="pw-sketch-legacy-wrap">
      <MathInkBoard
        source={source}
        questionId={questionId}
        onDocumentChange={handleDocumentChange}
      />
    </div>
  );
};
