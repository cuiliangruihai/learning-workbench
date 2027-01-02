import React, { useEffect, useId, useRef, useState } from "react";
import { Check, Copy, Sparkles, X } from "lucide-react";
import { serviceOrigin } from "@/contracts/serviceOrigin";
import { useDialogFocus } from "@/design-system";
import type { PdfHighlightRect } from "./pdfHighlightStore";

export interface PdfClipDraft {
  bookTitle: string;
  bookKey: string;
  page: number;
  text: string;
  rects?: PdfHighlightRect[];
}

export interface PdfClipToCardModalProps {
  clip: PdfClipDraft | null;
  scrollerRef: React.RefObject<HTMLDivElement | null>;
  onClose: () => void;
}

export function formatPdfAnchor(title: string, page: number, excerpt?: string): string {
  const cleanTitle = title.trim() || "PDF";
  const header = `> 来源：《${cleanTitle}》第 ${page} 页`;
  const cleanExcerpt = excerpt?.trim();
  return cleanExcerpt ? `${header}\n> ${cleanExcerpt}` : header;
}

function captureRegionPngBase64(
  scroller: HTMLDivElement | null,
  page: number,
  rects?: PdfHighlightRect[],
): string | null {
  if (!scroller || !rects || rects.length === 0) return null;
  const pageWrap = scroller.querySelector<HTMLElement>(`.mw-pdf-page-wrap[data-page="${page}"]`);
  const srcCanvas = pageWrap?.querySelector<HTMLCanvasElement>(".mw-pdf-canvas");
  if (!srcCanvas || srcCanvas.width === 0 || srcCanvas.height === 0) return null;

  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  for (const r of rects) {
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.w);
    maxY = Math.max(maxY, r.y + r.h);
  }
  const sx = Math.max(0, Math.floor(minX * srcCanvas.width));
  const sy = Math.max(0, Math.floor(minY * srcCanvas.height));
  const sw = Math.max(
    1,
    Math.min(srcCanvas.width - sx, Math.ceil((maxX - minX) * srcCanvas.width)),
  );
  const sh = Math.max(
    1,
    Math.min(srcCanvas.height - sy, Math.ceil((maxY - minY) * srcCanvas.height)),
  );

  const out = document.createElement("canvas");
  out.width = sw;
  out.height = sh;
  const ctx = out.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(srcCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
  try {
    const dataUrl = out.toDataURL("image/png");
    const comma = dataUrl.indexOf(",");
    return comma >= 0 ? dataUrl.slice(comma + 1) : null;
  } catch {
    return null;
  } finally {
    out.width = 0;
  }
}

export const PdfClipToCardModal: React.FC<PdfClipToCardModalProps> = ({
  clip,
  scrollerRef,
  onClose,
}) => {
  const [stem, setStem] = useState("");
  const [answer, setAnswer] = useState("");
  const [subject, setSubject] = useState("");
  const [deck, setDeck] = useState("");
  const [addToFsrs, setAddToFsrs] = useState(true);
  const [ocrBusy, setOcrBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [copiedAnchor, setCopiedAnchor] = useState(false);
  const [savedPath, setSavedPath] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const modalRef = useRef<HTMLDivElement | null>(null);
  const stemRef = useRef<HTMLTextAreaElement | null>(null);
  const baseId = useId();

  useDialogFocus({
    open: Boolean(clip),
    containerRef: modalRef,
    initialFocusRef: stemRef,
    onClose: () => {
      if (!saving) onClose();
    },
    closeOnEscape: !saving,
  });

  useEffect(() => {
    if (!clip) return;
    setStem(clip.text.trim());
    setAnswer("");
    setSubject("");
    setDeck(clip.bookTitle);
    setAddToFsrs(true);
    setSavedPath(null);
    setCopiedAnchor(false);
    setError(null);

    // If area highlight has no text layer excerpt, attempt math/multilingual OCR on the clipped canvas region.
    if (!clip.text.trim() && clip.rects && clip.rects.length > 0) {
      const pngBase64 = captureRegionPngBase64(scrollerRef.current, clip.page, clip.rects);
      if (pngBase64) {
        let cancelled = false;
        setOcrBusy(true);
        void fetch(`${serviceOrigin}/api/practice/ocr`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ pngBase64, mode: "math" }),
        })
          .then(async (res) => {
            if (!res.ok) return null;
            return (await res.json().catch(() => null)) as {
              latex?: string;
              text?: string;
            } | null;
          })
          .then((result) => {
            if (cancelled || !result) return;
            const recognized = (result.latex || result.text || "").trim();
            if (recognized) setStem(recognized);
          })
          .catch(() => {})
          .finally(() => {
            if (!cancelled) setOcrBusy(false);
          });
        return () => {
          cancelled = true;
        };
      }
    }
    setOcrBusy(false);
  }, [clip, scrollerRef]);

  if (!clip) return null;

  const anchorText = formatPdfAnchor(clip.bookTitle, clip.page, stem || clip.text);

  const handleCopyAnchor = async () => {
    try {
      await navigator.clipboard?.writeText(anchorText);
      setCopiedAnchor(true);
      window.setTimeout(() => setCopiedAnchor(false), 1800);
    } catch {
      setError("无法写入剪贴板，手动复制内容。");
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    const trimmedStem = stem.trim();
    if (!trimmedStem) {
      setError("输入题干后再制卡。");
      stemRef.current?.focus();
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`${serviceOrigin}/api/practice/questions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subject: subject.trim() || "综合练习",
          deck: deck.trim() || clip.bookTitle,
          kind: "qa",
          stem: trimmedStem,
          correctAnswer: answer.trim() || "待补充解答",
          explanation: `来源：《${clip.bookTitle}》第 ${clip.page} 页`,
          addToFsrs,
        }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error || "无法保存到题库，确认服务已启动后重试。");
      }
      const data = (await res.json()) as { sourcePath?: string };
      setSavedPath(data.sourcePath ?? "check/");
    } catch (err) {
      setError(
        err instanceof Error && /[\u4e00-\u9fff]/.test(err.message)
          ? err.message
          : "无法保存到题库，检查工作台服务后重试。",
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="mw-pdf-clip-backdrop"
      onClick={() => {
        if (!saving) onClose();
      }}
    >
      <div
        ref={modalRef}
        tabIndex={-1}
        className="mw-pdf-clip-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="制卡"
        data-testid="pdf-clip-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="mw-pdf-clip-head">
          <h2>制卡 · 第 {clip.page} 页</h2>
          <button
            type="button"
            className="mw-books-btn is-icon"
            aria-label="关闭"
            onClick={() => {
              if (!saving) onClose();
            }}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </header>

        {savedPath ? (
          <div className="mw-pdf-clip-done">
            <p>已写入 {savedPath}</p>
            <div className="mw-pdf-clip-actions">
              <button
                type="button"
                className="mw-books-btn"
                onClick={() => void handleCopyAnchor()}
              >
                {copiedAnchor ? (
                  <Check size={13} aria-hidden="true" />
                ) : (
                  <Copy size={13} aria-hidden="true" />
                )}
                <span>{copiedAnchor ? "已复制锚点" : "复制页码锚点"}</span>
              </button>
              <button type="button" className="mw-books-btn is-active" onClick={onClose}>
                完成
              </button>
            </div>
          </div>
        ) : (
          <form className="mw-pdf-clip-form" noValidate onSubmit={(e) => void handleSubmit(e)}>
            <div className="mw-pdf-clip-row">
              <label htmlFor={`${baseId}-subject`}>
                <span>学科</span>
                <input
                  id={`${baseId}-subject`}
                  type="text"
                  placeholder="可选"
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                />
              </label>
              <label htmlFor={`${baseId}-deck`}>
                <span>题组</span>
                <input
                  id={`${baseId}-deck`}
                  type="text"
                  placeholder={clip.bookTitle}
                  value={deck}
                  onChange={(e) => setDeck(e.target.value)}
                />
              </label>
            </div>

            <label className="mw-pdf-clip-field" htmlFor={`${baseId}-stem`}>
              <span className="mw-pdf-clip-label-row">
                <span>题干</span>
                {ocrBusy ? (
                  <span className="mw-pdf-clip-ocr-tag">
                    <Sparkles size={11} aria-hidden="true" />
                    识别中…
                  </span>
                ) : null}
              </span>
              <textarea
                ref={stemRef}
                id={`${baseId}-stem`}
                rows={4}
                value={stem}
                onChange={(e) => {
                  setStem(e.target.value);
                  if (error) setError(null);
                }}
              />
            </label>

            <label className="mw-pdf-clip-field" htmlFor={`${baseId}-answer`}>
              <span>参考答案（可选）</span>
              <textarea
                id={`${baseId}-answer`}
                rows={2}
                value={answer}
                onChange={(e) => setAnswer(e.target.value)}
              />
            </label>

            <label className="mw-pdf-clip-check">
              <input
                type="checkbox"
                checked={addToFsrs}
                onChange={(e) => setAddToFsrs(e.target.checked)}
              />
              <span>加入 FSRS</span>
            </label>

            {error ? (
              <p className="mw-pdf-clip-error" role="alert">
                {error}
              </p>
            ) : null}

            <div className="mw-pdf-clip-actions">
              <button
                type="button"
                className="mw-books-btn"
                onClick={() => void handleCopyAnchor()}
              >
                {copiedAnchor ? (
                  <Check size={13} aria-hidden="true" />
                ) : (
                  <Copy size={13} aria-hidden="true" />
                )}
                <span>{copiedAnchor ? "已复制锚点" : "复制页码锚点"}</span>
              </button>
              <div className="mw-pdf-clip-submit-group">
                <button type="button" className="mw-books-btn" disabled={saving} onClick={onClose}>
                  取消
                </button>
                <button
                  type="submit"
                  className="mw-books-btn is-active"
                  aria-disabled={saving || undefined}
                  aria-busy={saving || undefined}
                >
                  {saving ? "保存中…" : "存入题库"}
                </button>
              </div>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
