import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Layers,
  LocateFixed,
  Play,
  Square,
  Volume2,
} from "lucide-react";
import type { WorkbenchBackend } from "@/contracts/ipc";
import type { Fsrs7ScheduleSnapshot, ParsedFlashcard } from "@/contracts/types";
import { fitDisplayMath, renderMarkdownToHtml } from "@/editor/markdownSyntax";
import "./card-preview.css";

export interface CardPreviewPaneProps {
  notePath: string | null;
  noteContent: string | null;
  cursorLine: number | null; // 1-based cursor line in active editor
  backend: WorkbenchBackend;
  onJumpToLine?: (line1Based: number) => void;
  onOpenFullReview?: (deckPath?: string) => void;
}

interface CardSnapshot {
  notePath: string;
  cards: ParsedFlashcard[];
}

const EDIT_DEBOUNCE_MS = 100;

const STATUS_LABELS: Record<ParsedFlashcard["status"], string> = {
  new: "新卡",
  learning: "学习中",
  due: "待复习",
  scheduled: "已排程",
};

const ALGORITHM_LABELS: Record<Fsrs7ScheduleSnapshot["algorithm"], string> = {
  fsrs7: "FSRS-7",
  fsrs6: "FSRS-6",
  sm2: "SM-2",
};

function shortNoteTitle(notePath: string): string {
  const normalized = notePath.replace(/\\/g, "/");
  const base = normalized.split("/").pop() ?? normalized;
  return base.replace(/\.md$/i, "");
}

function shortAssetLabel(assetPath: string): string {
  const normalized = assetPath.replace(/\\/g, "/");
  return normalized.split("/").pop() ?? normalized;
}

function formatStabilityDays(days: number): string {
  if (!Number.isFinite(days)) return "—";
  return `${days.toFixed(2)} 天`;
}

function formatDifficulty(difficulty: number): string {
  if (!Number.isFinite(difficulty)) return "—";
  return difficulty.toFixed(2);
}

function formatRetrievability(retrievability: number | null): string {
  if (retrievability == null || !Number.isFinite(retrievability)) return "—";
  const pct = retrievability * 100;
  const rounded = Math.round(pct);
  if (Math.abs(pct - rounded) < 0.05) {
    return `${rounded}%`;
  }
  return `${pct.toFixed(1)}%`;
}

function formatDueDateTime(dueAtMs: number, dueIso: string): string {
  if (Number.isFinite(dueAtMs) && dueAtMs > 0) {
    const dt = new Date(dueAtMs);
    if (!Number.isNaN(dt.getTime())) {
      const y = dt.getFullYear();
      const m = String(dt.getMonth() + 1).padStart(2, "0");
      const d = String(dt.getDate()).padStart(2, "0");
      const hh = String(dt.getHours()).padStart(2, "0");
      const mm = String(dt.getMinutes()).padStart(2, "0");
      return `${y}-${m}-${d} ${hh}:${mm}`;
    }
  }
  if (dueIso) {
    return dueIso.slice(0, 16).replace("T", " ");
  }
  return "—";
}

function cardTypeBadge(card: ParsedFlashcard): string | null {
  if (card.cardType === "single-reversed" || card.cardType === "multi-reversed") {
    return card.cardIndexInQuestion === 0 ? "双向 · 正面" : "双向 · 反面";
  }
  if (card.cardType === "cloze") {
    return `填空 #${card.cardIndexInQuestion + 1}`;
  }
  return null;
}

/**
 * Resolves which card index should be selected for a given 1-based cursor line.
 * - Prefers cards whose `[startLine, endLine]` covers `cursorLine`.
 * - Otherwise selects the nearest preceding card with `startLine <= cursorLine`.
 * - Preserves sibling index when multiple cards share the same `startLine`
 *   (e.g., reversed `:::` / `??` pairs or multi-cloze siblings).
 */
export function resolveCardIndexForCursor(
  cards: readonly ParsedFlashcard[],
  cursorLine: number | null,
  currentIndex: number,
  sameNote: boolean,
): number {
  if (cards.length === 0) return 0;

  if (cursorLine == null || !Number.isFinite(cursorLine)) {
    if (sameNote && Number.isInteger(currentIndex)) {
      return Math.max(0, Math.min(currentIndex, cards.length - 1));
    }
    return 0;
  }

  let coverStart = -1;
  let coverEnd = -1;
  for (let i = 0; i < cards.length; i++) {
    const card = cards[i];
    if (card.startLine <= cursorLine && cursorLine <= card.endLine) {
      if (coverStart === -1) coverStart = i;
      coverEnd = i;
    }
  }
  if (coverStart !== -1) {
    if (sameNote && currentIndex >= coverStart && currentIndex <= coverEnd) {
      return currentIndex;
    }
    return coverStart;
  }

  let end = -1;
  for (let i = cards.length - 1; i >= 0; i--) {
    if (cards[i].startLine <= cursorLine) {
      end = i;
      break;
    }
  }
  if (end === -1) {
    end = 0;
  }

  let start = end;
  while (start > 0 && cards[start - 1].startLine === cards[end].startLine) {
    start--;
  }
  while (end + 1 < cards.length && cards[end + 1].startLine === cards[start].startLine) {
    end++;
  }

  if (sameNote && currentIndex >= start && currentIndex <= end) {
    return currentIndex;
  }
  return start;
}

export const CardPreviewPane: React.FC<CardPreviewPaneProps> = ({
  notePath,
  noteContent,
  cursorLine,
  backend,
  onJumpToLine,
  onOpenFullReview,
}) => {
  const [snapshot, setSnapshot] = useState<CardSnapshot | null>(null);
  const [selectedIndex, setSelectedIndex] = useState<number>(0);
  const [hasLoaded, setHasLoaded] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [resolvedAssets, setResolvedAssets] = useState<Record<string, string>>({});
  const [playingAudio, setPlayingAudio] = useState<string | null>(null);

  const revisionRef = useRef<number>(0);
  const prevNotePathRef = useRef<string | null>(null);
  const loadedNotePathRef = useRef<string | null>(null);
  const prevCursorLineRef = useRef<number | null>(cursorLine);
  const cursorLineRef = useRef<number | null>(cursorLine);
  const selectedIndexRef = useRef<number>(selectedIndex);
  const noteContentRef = useRef<string | null>(noteContent);
  const previewBodyRef = useRef<HTMLDivElement | null>(null);
  const audioElRef = useRef<HTMLAudioElement | null>(null);

  cursorLineRef.current = cursorLine;
  selectedIndexRef.current = selectedIndex;
  noteContentRef.current = noteContent;

  const stopAudio = useCallback(() => {
    const el = audioElRef.current;
    if (el) {
      try {
        el.pause();
        el.currentTime = 0;
      } catch {
        // Ignore audio reset errors in non-media environments (e.g. jsdom).
      }
    }
    setPlayingAudio(null);
  }, []);

  useEffect(() => {
    return () => {
      stopAudio();
      audioElRef.current = null;
    };
  }, [stopAudio]);

  const runParse = useCallback(
    async (targetPath: string, targetContent: string | null, revision: number) => {
      if (!backend.parseNoteCards) {
        if (revision !== revisionRef.current) return;
        loadedNotePathRef.current = targetPath;
        setSnapshot({ notePath: targetPath, cards: [] });
        setSelectedIndex(0);
        setLoadError(null);
        setHasLoaded(true);
        return;
      }

      try {
        const cards = await backend.parseNoteCards(targetPath, targetContent);
        if (revision !== revisionRef.current) return;
        const sameNote = loadedNotePathRef.current === targetPath;
        loadedNotePathRef.current = targetPath;
        const nextIndex = resolveCardIndexForCursor(
          cards,
          cursorLineRef.current,
          selectedIndexRef.current,
          sameNote,
        );
        setSnapshot({ notePath: targetPath, cards });
        setSelectedIndex(nextIndex);
        setLoadError(null);
        setHasLoaded(true);
      } catch {
        if (revision !== revisionRef.current) return;
        setSnapshot({ notePath: targetPath, cards: [] });
        setSelectedIndex(0);
        setLoadError("闪卡解析失败");
        setHasLoaded(true);
      }
    },
    [backend],
  );

  // Load cards immediately on notePath change, debounced ~100ms on noteContent edits.
  useEffect(() => {
    const revision = ++revisionRef.current;

    if (!notePath) {
      prevNotePathRef.current = null;
      loadedNotePathRef.current = null;
      setSnapshot(null);
      setSelectedIndex(0);
      setLoadError(null);
      setHasLoaded(true);
      stopAudio();
      return;
    }

    const pathChanged = prevNotePathRef.current !== notePath;
    prevNotePathRef.current = notePath;

    if (pathChanged) {
      stopAudio();
      setHasLoaded(false);
      void runParse(notePath, noteContent, revision);
      return;
    }

    const timer = window.setTimeout(() => {
      void runParse(notePath, noteContent, revision);
    }, EDIT_DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
    };
  }, [notePath, noteContent, runParse, stopAudio]);

  // Refresh FSRS-7 telemetry when review state changes elsewhere in the workbench.
  useEffect(() => {
    if (!notePath || !backend.onReviewStateChange) return;
    return backend.onReviewStateChange(() => {
      const revision = ++revisionRef.current;
      void runParse(notePath, noteContentRef.current, revision);
    });
  }, [backend, notePath, runParse]);

  // Cursor-following when active editor cursor line updates.
  useEffect(() => {
    if (prevCursorLineRef.current === cursorLine) return;
    prevCursorLineRef.current = cursorLine;
    if (!snapshot || snapshot.notePath !== notePath || snapshot.cards.length === 0) {
      return;
    }
    setSelectedIndex((prev) => resolveCardIndexForCursor(snapshot.cards, cursorLine, prev, true));
  }, [cursorLine, notePath, snapshot]);

  const cards = snapshot && snapshot.notePath === notePath ? snapshot.cards : [];
  const safeIndex = cards.length > 0 ? Math.max(0, Math.min(selectedIndex, cards.length - 1)) : 0;
  const activeCard = cards[safeIndex] ?? null;

  // Stop playing audio when switching to another card.
  useEffect(() => {
    stopAudio();
  }, [activeCard?.id, stopAudio]);

  const syncResolveAsset = useCallback(
    (rawPath: string) => {
      if (!notePath) return rawPath;
      return resolvedAssets[`${notePath}::${rawPath}`] ?? rawPath;
    },
    [notePath, resolvedAssets],
  );

  const renderedFaces = useMemo(() => {
    if (!activeCard || !notePath) return null;
    const frontDoc = renderMarkdownToHtml(activeCard.front, {
      notePath,
      resolveAssetUrl: syncResolveAsset,
    });
    const backDoc = renderMarkdownToHtml(activeCard.back, {
      notePath,
      resolveAssetUrl: syncResolveAsset,
    });
    const assets = [...new Set([...frontDoc.assets, ...backDoc.assets, ...activeCard.audioEmbeds])];
    return {
      frontHtml: frontDoc.html,
      backHtml: backDoc.html,
      assets,
    };
  }, [activeCard, notePath, syncResolveAsset]);

  // Resolve embedded media & audio URLs asynchronously via backend.
  useEffect(() => {
    if (!notePath || !renderedFaces || renderedFaces.assets.length === 0) return;
    let cancelled = false;
    const pending = renderedFaces.assets.filter(
      (asset) => !(`${notePath}::${asset}` in resolvedAssets),
    );
    if (pending.length === 0) return;

    void Promise.all(
      pending.map(async (assetPath) => {
        try {
          const url = await backend.resolveAssetUrl(assetPath, notePath);
          return [`${notePath}::${assetPath}`, url] as const;
        } catch {
          return [`${notePath}::${assetPath}`, assetPath] as const;
        }
      }),
    ).then((pairs) => {
      if (cancelled) return;
      setResolvedAssets((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const [k, v] of pairs) {
          if (next[k] !== v) {
            if (v) next[k] = v;
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    });

    return () => {
      cancelled = true;
    };
  }, [backend, notePath, renderedFaces, resolvedAssets]);

  // Auto-fit wide KaTeX display math inside the preview pane.
  useEffect(() => {
    const bodyEl = previewBodyRef.current;
    if (!bodyEl || !renderedFaces) return;

    let timer: number | null = null;
    const runFit = () => fitDisplayMath(bodyEl);
    runFit();

    const observer = new ResizeObserver(() => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        runFit();
      }, 120);
    });
    observer.observe(bodyEl);

    return () => {
      if (timer !== null) window.clearTimeout(timer);
      observer.disconnect();
    };
  }, [renderedFaces]);

  const handleToggleAudio = useCallback(
    async (embedPath: string) => {
      if (!notePath) return;
      if (playingAudio === embedPath) {
        stopAudio();
        return;
      }

      stopAudio();
      let url = resolvedAssets[`${notePath}::${embedPath}`];
      if (!url) {
        try {
          url = (await backend.resolveAssetUrl(embedPath, notePath)) ?? "";
          setResolvedAssets((prev) => ({
            ...prev,
            [`${notePath}::${embedPath}`]: url,
          }));
        } catch {
          url = embedPath;
        }
      }

      if (typeof Audio === "undefined") {
        setPlayingAudio(embedPath);
        return;
      }

      const audio = audioElRef.current ?? new Audio();
      audioElRef.current = audio;
      audio.src = url;
      audio.onended = () => setPlayingAudio((cur) => (cur === embedPath ? null : cur));
      audio.onerror = () => setPlayingAudio((cur) => (cur === embedPath ? null : cur));

      setPlayingAudio(embedPath);
      try {
        await audio.play();
      } catch {
        // Autoplay or jsdom audio playback restriction; keep UI resilient.
      }
    },
    [backend, notePath, playingAudio, resolvedAssets, stopAudio],
  );

  const handleFaceClick = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    if (!target) return;

    const calloutTitle = target.closest<HTMLElement>(".callout.is-collapsible > .callout-title");
    if (calloutTitle) {
      const callout = calloutTitle.parentElement;
      if (callout) {
        const collapsed = callout.classList.toggle("is-collapsed");
        calloutTitle.setAttribute("aria-expanded", String(!collapsed));
      }
      return;
    }

    const copyBtn = target.closest<HTMLButtonElement>("button.mw-codeblock-copy");
    if (copyBtn) {
      const codeEl = copyBtn.closest(".mw-codeblock")?.querySelector("pre > code");
      const text = codeEl?.textContent ?? "";
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(text);
      }
      copyBtn.classList.add("is-copied");
      window.setTimeout(() => copyBtn.classList.remove("is-copied"), 1500);
    }
  }, []);

  if (!notePath) {
    return (
      <aside className="mw-card-preview" aria-label="闪卡预览" data-testid="card-preview-pane">
        <div className="mw-card-preview-empty">
          <div className="mw-card-preview-empty-icon-wrap" aria-hidden="true">
            <Layers className="mw-card-preview-empty-icon" size={18} aria-hidden="true" />
          </div>
          <p className="mw-card-preview-empty-text">打开一篇含 #flashcards 标签的笔记以预览闪卡</p>
        </div>
      </aside>
    );
  }

  if (loadError) {
    return (
      <aside className="mw-card-preview" aria-label="闪卡预览" data-testid="card-preview-pane">
        <div className="mw-card-preview-empty">
          <p className="mw-card-preview-empty-text">{loadError}</p>
        </div>
      </aside>
    );
  }

  if (!activeCard) {
    return (
      <aside className="mw-card-preview" aria-label="闪卡预览" data-testid="card-preview-pane">
        <div className="mw-card-preview-empty">
          <div className="mw-card-preview-empty-icon-wrap" aria-hidden="true">
            <Layers className="mw-card-preview-empty-icon" size={18} aria-hidden="true" />
          </div>
          <p className="mw-card-preview-empty-text">
            {hasLoaded ? "当前笔记暂无闪卡" : "正在解析闪卡…"}
          </p>
        </div>
      </aside>
    );
  }

  const title = shortNoteTitle(notePath);
  const typeBadge = cardTypeBadge(activeCard);
  const schedule = activeCard.schedule;
  const statusLabel = STATUS_LABELS[activeCard.status];

  return (
    <aside className="mw-card-preview" aria-label="闪卡预览" data-testid="card-preview-pane">
      <header className="mw-card-preview-toolbar">
        <div className="mw-card-preview-meta-row">
          <span className="mw-card-preview-source" title={notePath}>
            {title}
          </span>
          {activeCard.deckPath && (
            <span className="mw-card-preview-deck-pill" title={activeCard.deckPath}>
              {activeCard.deckPath}
            </span>
          )}
        </div>

        <div className="mw-card-preview-actions-row">
          <div className="mw-card-preview-nav-group">
            <button
              type="button"
              className="mw-card-preview-btn"
              onClick={() => onJumpToLine?.(activeCard.startLine)}
              title={`定位到第 ${activeCard.startLine} 行源码`}
              aria-label="定位源码"
            >
              <LocateFixed size={13} aria-hidden="true" />
              <span>定位源码</span>
            </button>

            <div className="mw-card-preview-pager">
              <button
                type="button"
                className="mw-card-preview-icon-btn"
                onClick={() => setSelectedIndex((idx) => Math.max(0, idx - 1))}
                disabled={safeIndex <= 0}
                aria-label="上一张"
                title="上一张"
              >
                <ChevronLeft size={14} aria-hidden="true" />
              </button>
              <span
                className="mw-card-preview-count"
                role="status"
                aria-live="polite"
                data-testid="card-preview-count"
              >
                {safeIndex + 1} / {cards.length}
              </span>
              <button
                type="button"
                className="mw-card-preview-icon-btn"
                onClick={() => setSelectedIndex((idx) => Math.min(cards.length - 1, idx + 1))}
                disabled={safeIndex >= cards.length - 1}
                aria-label="下一张"
                title="下一张"
              >
                <ChevronRight size={14} aria-hidden="true" />
              </button>
            </div>
          </div>

          <button
            type="button"
            className="mw-card-preview-btn is-accent"
            onClick={() => onOpenFullReview?.(activeCard.deckPath)}
            title={`复习 ${activeCard.deckPath || "当前卡组"}`}
          >
            <Play size={12} aria-hidden="true" />
            <span>复习此卡组</span>
          </button>
        </div>
      </header>

      <div ref={previewBodyRef} className="mw-card-preview-body" onClick={handleFaceClick}>
        {(activeCard.context || typeBadge) && (
          <div className="mw-card-preview-context-row">
            {activeCard.context && (
              <nav
                className="mw-card-preview-context"
                aria-label="卡片上下文"
                title={activeCard.context}
              >
                {activeCard.context}
              </nav>
            )}
            {typeBadge && <span className="mw-card-preview-type-pill">{typeBadge}</span>}
          </div>
        )}

        <section className="mw-card-preview-face is-question" aria-label="题目">
          <h3 className="mw-card-preview-face-label">题目</h3>
          <div
            className="mw-reading-body mw-card-preview-markdown"
            data-testid="card-preview-front"
            dangerouslySetInnerHTML={{ __html: renderedFaces?.frontHtml ?? "" }}
          />
        </section>

        <section className="mw-card-preview-face is-answer" aria-label="答案">
          <h3 className="mw-card-preview-face-label">答案</h3>
          <div
            className="mw-reading-body mw-card-preview-markdown"
            data-testid="card-preview-back"
            dangerouslySetInnerHTML={{ __html: renderedFaces?.backHtml ?? "" }}
          />
        </section>

        {activeCard.audioEmbeds.length > 0 && (
          <div className="mw-card-preview-audio-bar" aria-label="音频附件">
            {activeCard.audioEmbeds.map((embed) => {
              const isPlaying = playingAudio === embed;
              const label = shortAssetLabel(embed);
              return (
                <button
                  key={embed}
                  type="button"
                  className={`mw-card-preview-audio-btn${isPlaying ? " is-playing" : ""}`}
                  onClick={() => void handleToggleAudio(embed)}
                  aria-label={isPlaying ? `停止播放 ${label}` : `播放音频 ${label}`}
                  title={embed}
                >
                  {isPlaying ? (
                    <Square size={12} aria-hidden="true" />
                  ) : (
                    <Volume2 size={13} aria-hidden="true" />
                  )}
                  <span className="mw-card-preview-audio-name">{label}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {schedule && (
        <footer
          className="mw-card-preview-telemetry"
          aria-label="FSRS-7 排期遥测"
          data-testid="card-preview-telemetry"
        >
          <div className="mw-card-preview-telemetry-head">
            <span className={`mw-card-preview-status is-${activeCard.status}`}>
              <span className="mw-card-preview-status-dot" aria-hidden="true" />
              <span className="mw-card-preview-telemetry-key">状态</span>
              <strong className="mw-card-preview-status-val">{statusLabel}</strong>
            </span>
            <span
              className="mw-card-preview-algo-pill"
              title={`复习 ${schedule.reps} 次 · 遗忘 ${schedule.lapses} 次`}
            >
              {ALGORITHM_LABELS[schedule.algorithm]} · {schedule.reps} 次
            </span>
          </div>

          <dl className="mw-card-preview-metrics">
            <div className="mw-card-preview-metric">
              <dt>稳定性 S</dt>
              <dd>{formatStabilityDays(schedule.stability)}</dd>
            </div>
            <div className="mw-card-preview-metric">
              <dt>快稳 S_fast</dt>
              <dd>{formatStabilityDays(schedule.stabilityFast)}</dd>
            </div>
            <div className="mw-card-preview-metric">
              <dt>难度 D</dt>
              <dd>{formatDifficulty(schedule.difficulty)}</dd>
            </div>
            <div className="mw-card-preview-metric">
              <dt>记忆率 R</dt>
              <dd>{formatRetrievability(schedule.retrievability)}</dd>
            </div>
            <div className="mw-card-preview-metric is-wide">
              <dt>下次复习时间</dt>
              <dd>{formatDueDateTime(schedule.dueAtMs, schedule.dueIso)}</dd>
            </div>
          </dl>
        </footer>
      )}
    </aside>
  );
};
