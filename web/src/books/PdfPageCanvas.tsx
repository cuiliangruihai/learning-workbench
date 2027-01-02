import React, { useEffect, useRef } from "react";
import { TextLayer, type PDFDocumentProxy, type RenderTask } from "pdfjs-dist";

const MAX_CANVAS_PIXELS = 12_000_000;

export interface PdfPageCanvasProps {
  doc: PDFDocumentProxy;
  pageNumber: number;
  width: number;
  height: number;
  scale: number;
  active: boolean;
  onMeasure?: (pageNumber: number, widthAt1: number, heightAt1: number) => void;
}

export const PdfPageCanvas: React.FC<PdfPageCanvasProps> = React.memo(function PdfPageCanvas({
  doc,
  pageNumber,
  width,
  height,
  scale,
  active,
  onMeasure,
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const textLayerRef = useRef<HTMLDivElement | null>(null);
  const renderTaskRef = useRef<RenderTask | null>(null);
  const textLayerTaskRef = useRef<TextLayer | null>(null);

  useEffect(() => {
    if (!active) {
      renderTaskRef.current?.cancel();
      renderTaskRef.current = null;
      textLayerTaskRef.current?.cancel();
      textLayerTaskRef.current = null;
      const canvas = canvasRef.current;
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
      const textEl = textLayerRef.current;
      if (textEl) textEl.innerHTML = "";
      return;
    }

    let cancelled = false;
    const render = async () => {
      try {
        const page = await doc.getPage(pageNumber);
        if (cancelled) return;
        const baseViewport = page.getViewport({ scale: 1 });
        onMeasure?.(pageNumber, baseViewport.width, baseViewport.height);

        const cssViewport = page.getViewport({ scale });
        const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
        const cssArea = Math.max(1, cssViewport.width * cssViewport.height);
        const renderScale =
          cssArea * dpr * dpr <= MAX_CANVAS_PIXELS
            ? dpr
            : Math.max(1, Math.sqrt(MAX_CANVAS_PIXELS / cssArea));
        const pixelViewport = page.getViewport({ scale: scale * renderScale });
        const canvas = canvasRef.current;
        if (!canvas || cancelled) return;

        renderTaskRef.current?.cancel();
        canvas.width = Math.max(1, Math.round(pixelViewport.width));
        canvas.height = Math.max(1, Math.round(pixelViewport.height));
        canvas.style.width = `${cssViewport.width}px`;
        canvas.style.height = `${cssViewport.height}px`;

        const ctx = canvas.getContext("2d");
        if (!ctx) return;

        const task = page.render({
          canvas,
          canvasContext: ctx,
          viewport: pixelViewport,
        });
        renderTaskRef.current = task;

        const textEl = textLayerRef.current;
        let textPromise: Promise<void> = Promise.resolve();
        if (textEl && typeof page.getTextContent === "function") {
          textLayerTaskRef.current?.cancel();
          textEl.innerHTML = "";
          textEl.style.width = `${cssViewport.width}px`;
          textEl.style.height = `${cssViewport.height}px`;
          textEl.style.setProperty("--total-scale-factor", String(scale));
          textPromise = page
            .getTextContent()
            .then((textContent) => {
              if (cancelled || !textLayerRef.current) return;
              const tl = new TextLayer({
                textContentSource: textContent,
                container: textLayerRef.current,
                viewport: cssViewport,
              });
              textLayerTaskRef.current = tl;
              return tl.render().finally(() => {
                if (textLayerTaskRef.current === tl) textLayerTaskRef.current = null;
              });
            })
            .catch(() => {
              // Ignore cancelled or malformed text layers on scanned PDFs.
            });
        }

        await Promise.all([task.promise, textPromise]);
        if (renderTaskRef.current === task) renderTaskRef.current = null;
      } catch (err) {
        if ((err as { name?: string })?.name === "RenderingCancelledException") return;
      }
    };
    void render();

    return () => {
      cancelled = true;
      renderTaskRef.current?.cancel();
      renderTaskRef.current = null;
      textLayerTaskRef.current?.cancel();
      textLayerTaskRef.current = null;
    };
  }, [active, doc, onMeasure, pageNumber, scale]);

  return (
    <div
      className="mw-pdf-page"
      style={{ width: `${Math.round(width)}px`, height: `${Math.round(height)}px` }}
    >
      <canvas ref={canvasRef} className="mw-pdf-canvas" />
      <div ref={textLayerRef} className="textLayer" />
      {!active ? <span className="mw-pdf-page-placeholder">{pageNumber}</span> : null}
    </div>
  );
});
