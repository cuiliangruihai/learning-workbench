import React from "react";
import {
  PDF_HIGHLIGHT_COLOR_MAP,
  type PdfHighlight,
  type PdfHighlightColor,
  type PdfHighlightRect,
} from "./pdfHighlightStore";

export interface PdfHighlightOverlayProps {
  highlights: readonly PdfHighlight[];
  selectedHighlightId: string | null;
  pulsingHighlightId: string | null;
  previewRect: PdfHighlightRect | null;
  activeColor: PdfHighlightColor;
  isDarkPaper: boolean;
}

export const PdfHighlightOverlay: React.FC<PdfHighlightOverlayProps> = React.memo(
  function PdfHighlightOverlay({
    highlights,
    selectedHighlightId,
    pulsingHighlightId,
    previewRect,
    activeColor,
    isDarkPaper,
  }) {
    if (highlights.length === 0 && !previewRect) return null;
    const previewColor = PDF_HIGHLIGHT_COLOR_MAP[activeColor];

    return (
      <div className="mw-pdf-hl-layer" aria-hidden="true">
        {highlights.map((item) => {
          const spec = PDF_HIGHLIGHT_COLOR_MAP[item.color];
          const bg = isDarkPaper ? spec.darkBg : spec.lightBg;
          const isSelected = item.id === selectedHighlightId;
          const isPulsing = item.id === pulsingHighlightId;
          return (
            <div
              key={item.id}
              className={`mw-pdf-hl-group ${item.kind === "area" ? "is-area" : ""} ${isSelected ? "is-selected" : ""} ${isPulsing ? "is-pulsing" : ""}`}
              data-highlight-id={item.id}
              data-highlight-color={item.color}
            >
              {item.rects.map((r, idx) => (
                <span
                  key={idx}
                  className="mw-pdf-hl-rect"
                  style={{
                    left: `${r.x * 100}%`,
                    top: `${r.y * 100}%`,
                    width: `${r.w * 100}%`,
                    height: `${r.h * 100}%`,
                    backgroundColor: bg,
                    borderColor: isSelected ? spec.dot : undefined,
                  }}
                />
              ))}
            </div>
          );
        })}

        {previewRect ? (
          <span
            className="mw-pdf-hl-preview"
            data-testid="pdf-highlight-preview"
            style={{
              left: `${previewRect.x * 100}%`,
              top: `${previewRect.y * 100}%`,
              width: `${previewRect.w * 100}%`,
              height: `${previewRect.h * 100}%`,
              backgroundColor: isDarkPaper ? previewColor.darkBg : previewColor.lightBg,
              borderColor: previewColor.dot,
            }}
          />
        ) : null}
      </div>
    );
  },
);
