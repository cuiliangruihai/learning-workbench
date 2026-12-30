import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import type { HeadingEntry, NoteDocument } from "@/contracts/types";
import { ArticleRail, computeScrollSpyState } from "./ArticleRail";
import { FrontmatterPanel } from "./FrontmatterPanel";
import { createEditorialExtensions, type WikiLinkClickHandler } from "./cm6Extensions";
import { applyThemeReactiveSvg, isDarkRootTheme } from "./svgTheme";
import {
  extractHeadingsFromMarkdown,
  fitDisplayMath,
  renderMarkdownToHtml,
  splitFrontmatter,
  updateFrontmatter,
  type FrontmatterValue,
} from "./markdownSyntax";

export interface EditorCursor {
  path: string;
  anchor: number;
  head: number;
}

export interface EditorialEditorProps {
  cursor?: EditorCursor;
  autoFocus?: boolean;
  document: NoteDocument;
  mode: "live" | "reading";
  onChange?: (nextContent: string, path: string) => void;
  onSave?: (content: string, path: string) => void | Promise<void>;
  onModeChange?: (nextMode: "live" | "reading") => void;
  onOpenLink?: WikiLinkClickHandler;
  onRename?: (path: string) => void;
  resolveAssetUrl?: (vaultRelPath: string, fromNotePath?: string) => string | Promise<string>;
  extraCmExtensions?: Extension[];
  allProperties?: readonly string[];
  honeycombSlot?: React.ReactNode;
  localMapSlot?: React.ReactNode;
  saveDebounceMs?: number;
  showRail?: boolean;
  className?: string;
}

function headingSignature(headings: readonly HeadingEntry[]): string {
  return headings.map((h) => `${h.level}:${h.line}:${h.text}`).join("\n");
}

/**
 * Computes the character offset immediately after YAML frontmatter (`---\n...\n---\n`),
 * handling both LF and CRLF line endings so Live Preview keeps frontmatter collapsed
 * when opening or switching notes.
 */
function getPostFrontmatterOffset(docText: string): number {
  const match = /^---[ \t]*\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(docText);
  if (!match) return 0;
  return Math.min(docText.length, match[0].length);
}

function cssClassesFromProps(
  props: Record<string, FrontmatterValue>,
  fallback: readonly string[],
): string[] {
  const raw = props.cssclasses ?? props.cssclass;
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === "string" && raw.trim()
      ? raw.split(/[,\s]+/)
      : fallback;
  return list.map((c) => String(c).trim()).filter((c) => /^[a-zA-Z0-9_-]+$/.test(c));
}

export const EditorialEditor: React.FC<EditorialEditorProps> = function EditorialEditor({
  document: noteDoc,
  cursor,
  autoFocus,
  mode,
  onChange,
  onSave,
  onModeChange,
  onOpenLink,
  onRename,
  resolveAssetUrl,
  extraCmExtensions,
  allProperties = [],
  honeycombSlot,
  localMapSlot,
  saveDebounceMs = 500,
  showRail = true,
  className,
}) {
  // Support controlled `mode` while also allowing standalone ⌘E toggle if `onModeChange` is omitted.
  const [uncontrolledMode, setUncontrolledMode] = useState<"live" | "reading">(mode);
  useEffect(() => {
    setUncontrolledMode(mode);
  }, [mode]);
  const activeMode = onModeChange ? mode : uncontrolledMode;

  const cmHostRef = useRef<HTMLDivElement | null>(null);
  const cmViewRef = useRef<EditorView | null>(null);
  const extraCompartmentRef = useRef<Compartment>(new Compartment());
  const readingScrollerRef = useRef<HTMLDivElement | null>(null);
  const readingBodyRef = useRef<HTMLDivElement | null>(null);

  // Hot-path refs: keep typing 100% outside React state!
  const latestContentRef = useRef<string>(noteDoc.content);
  const docPathRef = useRef<string>(noteDoc.path);
  const dirtyRef = useRef<boolean>(false);
  const saveTimerRef = useRef<number | null>(null);
  const metaSyncTimerRef = useRef<number | null>(null);
  const applyingExternalRef = useRef<boolean>(false);

  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  const onOpenLinkRef = useRef(onOpenLink);
  const onModeChangeRef = useRef(onModeChange);
  const resolveAssetUrlRef = useRef(resolveAssetUrl);
  const activeModeRef = useRef(activeMode);
  const saveDebounceRef = useRef(saveDebounceMs);

  onChangeRef.current = onChange;
  onSaveRef.current = onSave;
  onOpenLinkRef.current = onOpenLink;
  onModeChangeRef.current = onModeChange;
  resolveAssetUrlRef.current = resolveAssetUrl;
  activeModeRef.current = activeMode;
  saveDebounceRef.current = saveDebounceMs;

  // Snapshot used for Reading View rendering (only updated on mode switch or external prop sync)
  const [readingSnapshot, setReadingSnapshot] = useState<string>(noteDoc.content);

  // Headings & Frontmatter state — updated lazily ONLY when their signature actually changes
  const initialFm = useMemo(() => splitFrontmatter(noteDoc.content), [noteDoc.path]);
  const [frontmatterProps, setFrontmatterProps] = useState<Record<string, FrontmatterValue>>(
    () => initialFm.properties,
  );
  const rawYamlRef = useRef<string | null>(initialFm.rawYaml);

  const [headings, setHeadings] = useState<HeadingEntry[]>(() =>
    noteDoc.meta.headings.length > 0
      ? noteDoc.meta.headings
      : extractHeadingsFromMarkdown(noteDoc.content),
  );
  const headingSigRef = useRef<string>(headingSignature(headings));

  const [railSpy, setRailSpy] = useState<{ activeHeadingIndex: number; progress: number }>({
    activeHeadingIndex: headings.length > 0 ? 0 : -1,
    progress: 0,
  });

  const flushSave = useCallback(() => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (dirtyRef.current) {
      dirtyRef.current = false;
      onSaveRef.current?.(latestContentRef.current, docPathRef.current);
    }
  }, []);

  const scheduleSave = useCallback(() => {
    if (!onSaveRef.current) return;
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
    }
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      if (dirtyRef.current) {
        dirtyRef.current = false;
        onSaveRef.current?.(latestContentRef.current, docPathRef.current);
      }
    }, saveDebounceRef.current);
  }, []);

  const syncDerivedMetadataIfChanged = useCallback((content: string) => {
    const fm = splitFrontmatter(content);
    if (fm.rawYaml !== rawYamlRef.current) {
      rawYamlRef.current = fm.rawYaml;
      setFrontmatterProps(fm.properties);
    }
    const nextHeadings = extractHeadingsFromMarkdown(content);
    const nextSig = headingSignature(nextHeadings);
    if (nextSig !== headingSigRef.current) {
      headingSigRef.current = nextSig;
      setHeadings(nextHeadings);
    }
  }, []);

  const toggleMode = useCallback(() => {
    const next: "live" | "reading" = activeModeRef.current === "live" ? "reading" : "live";
    if (next === "reading") {
      setReadingSnapshot(latestContentRef.current);
      syncDerivedMetadataIfChanged(latestContentRef.current);
    }
    if (onModeChangeRef.current) {
      onModeChangeRef.current(next);
    } else {
      setUncontrolledMode(next);
    }
  }, [syncDerivedMetadataIfChanged]);

  // Sync when switching to another document or receiving external content updates
  useEffect(() => {
    const pathChanged = docPathRef.current !== noteDoc.path;
    if (pathChanged) {
      flushSave();
      docPathRef.current = noteDoc.path;
    }

    const contentDiffers = noteDoc.content !== latestContentRef.current;
    if (pathChanged || contentDiffers) {
      latestContentRef.current = noteDoc.content;
      dirtyRef.current = false;
      setReadingSnapshot(noteDoc.content);

      const fm = splitFrontmatter(noteDoc.content);
      rawYamlRef.current = fm.rawYaml;
      setFrontmatterProps(fm.properties);

      const nextHeadings =
        noteDoc.meta.headings.length > 0
          ? noteDoc.meta.headings
          : extractHeadingsFromMarkdown(noteDoc.content);
      headingSigRef.current = headingSignature(nextHeadings);
      setHeadings(nextHeadings);
      setRailSpy({ activeHeadingIndex: nextHeadings.length > 0 ? 0 : -1, progress: 0 });

      const view = cmViewRef.current;
      if (view) {
        const currentDoc = view.state.doc.toString();
        const docNeedsReplace = currentDoc !== noteDoc.content;
        const wasEmpty = currentDoc.length === 0;
        const sel = view.state.selection.main;
        const shouldResetCursor =
          (pathChanged && cursor?.path !== noteDoc.path) ||
          wasEmpty ||
          (!view.hasFocus && sel.from === 0 && sel.to === 0);

        if (docNeedsReplace || shouldResetCursor) {
          const nextAnchor = getPostFrontmatterOffset(noteDoc.content.replace(/\r\n?/g, "\n"));
          applyingExternalRef.current = true;
          view.dispatch({
            ...(docNeedsReplace
              ? { changes: { from: 0, to: view.state.doc.length, insert: noteDoc.content } }
              : {}),
            ...(shouldResetCursor
              ? { selection: { anchor: nextAnchor }, scrollIntoView: false }
              : {}),
          });
          applyingExternalRef.current = false;
          if (pathChanged) {
            view.scrollDOM.scrollTop = 0;
          }
        }
      }
    }
  }, [noteDoc.path, noteDoc.content, noteDoc.meta.headings, flushSave]);

  // Keep Reading View snapshot fresh whenever entering reading mode
  useEffect(() => {
    if (activeMode === "reading") {
      setReadingSnapshot(latestContentRef.current);
      syncDerivedMetadataIfChanged(latestContentRef.current);
    }
  }, [activeMode, syncDerivedMetadataIfChanged]);

  const articleMainRef = useRef<HTMLDivElement | null>(null);
  const prevNotePathRef = useRef<string | null>(null);

  // GPU-composited note switch transition (keeps CM6 instance mounted)
  useEffect(() => {
    const nextPath = noteDoc.meta.path;
    const prevPath = prevNotePathRef.current;
    prevNotePathRef.current = nextPath;
    if (!prevPath || prevPath === nextPath) return;
    if (typeof window === "undefined") return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches) return;
    const el = articleMainRef.current;
    if (!el || typeof el.animate !== "function") return;
    el.animate(
      [
        { opacity: 0.6, transform: "translate3d(0, 5px, 0)" },
        { opacity: 1, transform: "translate3d(0, 0, 0)" },
      ],
      { duration: 130, easing: "cubic-bezier(0.16, 1, 0.3, 1)" },
    );
  }, [noteDoc.meta.path]);

  // Mount CodeMirror 6 EditorView when in live mode
  useEffect(() => {
    if (activeMode !== "live") {
      if (cmViewRef.current) {
        cmViewRef.current.destroy();
        cmViewRef.current = null;
      }
      return;
    }

    const host = cmHostRef.current;
    if (!host) return;

    const toggleHighlightSelection = (view: EditorView) => {
      const { from, to } = view.state.selection.main;
      const selected = view.state.sliceDoc(from, to);
      if (selected.startsWith("==") && selected.endsWith("==") && selected.length >= 4) {
        view.dispatch({
          changes: { from, to, insert: selected.slice(2, -2) },
          selection: { anchor: from, head: to - 4 },
        });
      } else {
        view.dispatch({
          changes: { from, to, insert: `==${selected}==` },
          selection: { anchor: from + 2, head: to + 2 },
        });
      }
      return true;
    };

    const shortcutKeymap = keymap.of([
      {
        key: "Mod-e",
        preventDefault: true,
        run: () => {
          toggleMode();
          return true;
        },
      },
      {
        key: "Mod-s",
        preventDefault: true,
        run: () => {
          flushSave();
          return true;
        },
      },
      {
        key: "Alt-Shift-l",
        preventDefault: true,
        run: toggleHighlightSelection,
      },
    ]);

    const macHighlightHandler = EditorView.domEventHandlers({
      keydown(event, view) {
        if (
          event.altKey &&
          event.shiftKey &&
          !event.metaKey &&
          !event.ctrlKey &&
          (event.code === "KeyL" || event.key.toLowerCase() === "l")
        ) {
          event.preventDefault();
          toggleHighlightSelection(view);
          return true;
        }
        return false;
      },
    });

    const updateListener = EditorView.updateListener.of((update) => {
      if (cursor && (update.selectionSet || update.docChanged)) {
        const { anchor, head } = update.state.selection.main;
        Object.assign(cursor, { path: docPathRef.current, anchor, head });
      }
      if (!update.docChanged || applyingExternalRef.current) return;
      const nextContent = update.state.doc.toString();
      latestContentRef.current = nextContent;
      dirtyRef.current = true;
      onChangeRef.current?.(nextContent, docPathRef.current);
      scheduleSave();

      // Lazily re-check headings & frontmatter without re-rendering on normal prose typing
      if (metaSyncTimerRef.current !== null) {
        window.clearTimeout(metaSyncTimerRef.current);
      }
      metaSyncTimerRef.current = window.setTimeout(() => {
        metaSyncTimerRef.current = null;
        syncDerivedMetadataIfChanged(latestContentRef.current);
      }, 350);
    });

    const initialDoc = latestContentRef.current.replace(/\r\n?/g, "\n");
    const saved = cursor?.path === docPathRef.current ? cursor : null;
    const initialAnchor = saved
      ? Math.min(saved.anchor, initialDoc.length)
      : getPostFrontmatterOffset(initialDoc);

    const state = EditorState.create({
      doc: initialDoc,
      selection: {
        anchor: initialAnchor,
        head: saved ? Math.min(saved.head, initialDoc.length) : initialAnchor,
      },
      extensions: [
        shortcutKeymap,
        macHighlightHandler,
        updateListener,
        ...createEditorialExtensions({
          onOpenLink: (target, heading, ev) => onOpenLinkRef.current?.(target, heading, ev),
          resolveAssetUrl: resolveAssetUrlRef.current
            ? (rawPath) =>
                resolveAssetUrlRef.current
                  ? resolveAssetUrlRef.current(rawPath, docPathRef.current)
                  : rawPath
            : undefined,
          notePath: docPathRef.current,
          extraExtensions: extraCmExtensions,
          extraCompartment: extraCompartmentRef.current,
        }),
      ],
    });

    const view = new EditorView({ state, parent: host });
    cmViewRef.current = view;
    if (autoFocus) view.focus();
    if (saved) view.dispatch({ scrollIntoView: true });

    return () => {
      if (metaSyncTimerRef.current !== null) {
        window.clearTimeout(metaSyncTimerRef.current);
        metaSyncTimerRef.current = null;
      }
      view.destroy();
      cmViewRef.current = null;
    };
  }, [
    activeMode,
    autoFocus,
    cursor,
    flushSave,
    scheduleSave,
    syncDerivedMetadataIfChanged,
    toggleMode,
  ]);

  // Dynamically reconfigure external CM6 extensions without remounting EditorView
  useEffect(() => {
    const view = cmViewRef.current;
    if (!view) return;
    view.dispatch({
      effects: extraCompartmentRef.current.reconfigure(extraCmExtensions ?? []),
    });
  }, [extraCmExtensions]);

  // Flush unsaved edits on unmount
  useEffect(() => {
    return () => {
      if (metaSyncTimerRef.current !== null) {
        window.clearTimeout(metaSyncTimerRef.current);
      }
      flushSave();
    };
  }, [flushSave]);

  // Keyboard shortcut handler for ⌘E & ⌘S in Reading View (and standalone container fallback)
  const handleContainerKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (event.defaultPrevented || !(event.metaKey || event.ctrlKey)) return;
      const key = event.key.toLowerCase();
      if (event.code === "KeyE" || key === "e") {
        event.preventDefault();
        toggleMode();
      } else if (event.code === "KeyS" || key === "s") {
        event.preventDefault();
        flushSave();
      }
    },
    [toggleMode, flushSave],
  );

  // Interactive Frontmatter property update handler
  const handleFrontmatterChange = useCallback(
    (nextProps: Record<string, FrontmatterValue>) => {
      setFrontmatterProps(nextProps);
      const nextContent = updateFrontmatter(latestContentRef.current, nextProps);
      const fm = splitFrontmatter(nextContent);
      rawYamlRef.current = fm.rawYaml;
      latestContentRef.current = nextContent;
      dirtyRef.current = true;

      const view = cmViewRef.current;
      if (view && view.state.doc.toString() !== nextContent) {
        applyingExternalRef.current = true;
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: nextContent },
        });
        applyingExternalRef.current = false;
      }
      if (activeModeRef.current === "reading") {
        setReadingSnapshot(nextContent);
      }
      onChangeRef.current?.(nextContent, docPathRef.current);
      scheduleSave();
    },
    [scheduleSave],
  );

  // Synchronous asset resolution cache for Reading View (scoped per note path)
  const [resolvedAssets, setResolvedAssets] = useState<Record<string, string>>({});

  const syncResolveAsset = useCallback(
    (rawPath: string): string => {
      const cacheKey = `${noteDoc.path}::${rawPath}`;
      if (resolvedAssets[cacheKey]) return resolvedAssets[cacheKey];
      if (!resolveAssetUrl) return rawPath;
      const result = resolveAssetUrl(rawPath, noteDoc.path);
      return typeof result === "string" ? result : rawPath;
    },
    [resolvedAssets, resolveAssetUrl, noteDoc.path],
  );

  const renderedDoc = useMemo(() => {
    if (activeMode !== "reading") return null;
    return renderMarkdownToHtml(readingSnapshot, {
      notePath: noteDoc.path,
      resolveAssetUrl: syncResolveAsset,
    });
  }, [activeMode, readingSnapshot, noteDoc.path, syncResolveAsset]);

  // Resolve async asset URLs (e.g. Tauri convertFileSrc) cleanly
  useEffect(() => {
    if (
      activeMode !== "reading" ||
      !renderedDoc ||
      !resolveAssetUrl ||
      renderedDoc.assets.length === 0
    ) {
      return;
    }
    let cancelled = false;
    const pending = renderedDoc.assets.filter((a) => !resolvedAssets[`${noteDoc.path}::${a}`]);
    if (pending.length === 0) return;

    Promise.all(
      pending.map(async (assetPath) => {
        try {
          const url = await resolveAssetUrl(assetPath, noteDoc.path);
          return [`${noteDoc.path}::${assetPath}`, url] as const;
        } catch {
          return [`${noteDoc.path}::${assetPath}`, assetPath] as const;
        }
      }),
    ).then((pairs) => {
      if (cancelled) return;
      setResolvedAssets((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const [k, v] of pairs) {
          if (next[k] !== v) {
            next[k] = v;
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    });

    return () => {
      cancelled = true;
    };
  }, [activeMode, renderedDoc, resolveAssetUrl, noteDoc.path, resolvedAssets]);

  // Keep inline/asset SVG diagrams synced with the active app theme (ignoring OS appearance)
  const [domThemeIsDark, setDomThemeIsDark] = useState<boolean>(() => isDarkRootTheme());
  useEffect(() => {
    if (typeof document === "undefined" || typeof MutationObserver === "undefined") return;
    const sync = () => setDomThemeIsDark(isDarkRootTheme());
    sync();
    const obs = new MutationObserver(sync);
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    const containerEl = activeMode === "reading" ? readingBodyRef.current : cmHostRef.current;
    if (!containerEl) return;

    if (activeMode === "reading") {
      const videos = Array.from(containerEl.querySelectorAll<HTMLVideoElement>("video"));
      for (const v of videos) {
        const onLoaded = () => {
          if (v.currentTime === 0 && Number.isFinite(v.duration) && v.duration > 0.2) {
            try {
              v.currentTime = 0.1;
            } catch {
              // ignore seek error before buffer ready
            }
          }
        };
        if (v.readyState >= 1) onLoaded();
        else v.addEventListener("loadedmetadata", onLoaded, { once: true });
      }
    }

    const svgImgs = Array.from(
      containerEl.querySelectorAll<HTMLImageElement>('img[data-asset-kind="svg"]'),
    );
    if (svgImgs.length === 0) return;

    let cancelled = false;
    for (const img of svgImgs) {
      const origSrc = img.dataset.svgOrigSrc || img.getAttribute("src") || "";
      if (origSrc) {
        applyThemeReactiveSvg(img, origSrc, domThemeIsDark, () => cancelled);
      }
    }

    return () => {
      cancelled = true;
    };
  }, [activeMode, renderedDoc?.html, domThemeIsDark]);

  // Auto-fit display math on mount, content change, and resize
  useEffect(() => {
    if (activeMode !== "reading") return;
    const bodyEl = readingBodyRef.current;
    if (!bodyEl) return;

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
  }, [activeMode, renderedDoc?.html]);

  // Scroll-spy & Reading Progress synchronization (40% viewport threshold; skipped when rail is hidden)
  useEffect(() => {
    if (!showRail) return;
    const scroller =
      activeMode === "reading"
        ? readingScrollerRef.current
        : (cmViewRef.current?.scrollDOM ?? null);
    if (!scroller) return;

    const readingHeadings =
      activeMode === "reading"
        ? Array.from(
            readingBodyRef.current?.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6") ?? [],
          )
        : [];
    let rafId: number | null = null;

    const updateSpy = () => {
      rafId = null;
      const scrollerRect = scroller.getBoundingClientRect();
      const offsets: Array<{ index: number; top: number }> = [];

      if (activeMode === "reading") {
        for (let idx = 0; idx < readingHeadings.length; idx++) {
          offsets.push({
            index: idx,
            top: readingHeadings[idx].getBoundingClientRect().top - scrollerRect.top,
          });
        }
      } else {
        const view = cmViewRef.current;
        if (view) {
          for (let i = 0; i < headings.length; i++) {
            const ln = Math.max(1, Math.min(view.state.doc.lines, headings[i].line));
            const lineInfo = view.state.doc.line(ln);
            const block = view.lineBlockAt(lineInfo.from);
            offsets.push({ index: i, top: block.top - scroller.scrollTop });
          }
        }
      }

      const next = computeScrollSpyState({
        scrollTop: scroller.scrollTop,
        scrollHeight: scroller.scrollHeight,
        clientHeight: scroller.clientHeight,
        headingOffsets: offsets,
        thresholdRatio: 0.4,
      });

      setRailSpy((prev) =>
        prev.activeHeadingIndex === next.activeIndex && prev.progress === next.progress
          ? prev
          : { activeHeadingIndex: next.activeIndex, progress: next.progress },
      );
    };

    const scheduleSpy = () => {
      if (rafId === null) rafId = window.requestAnimationFrame(updateSpy);
    };

    scroller.addEventListener("scroll", scheduleSpy, { passive: true });
    scheduleSpy();

    return () => {
      scroller.removeEventListener("scroll", scheduleSpy);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [activeMode, headings, renderedDoc?.html, showRail]);

  // ArticleRail navigation actions
  const handleScrollTop = useCallback(() => {
    const scroller =
      activeModeRef.current === "reading"
        ? readingScrollerRef.current
        : (cmViewRef.current?.scrollDOM ?? null);
    scroller?.scrollTo({ top: 0 });
  }, []);

  const handleSelectHeading = useCallback((heading: HeadingEntry, index: number) => {
    if (activeModeRef.current === "reading") {
      const scroller = readingScrollerRef.current;
      const body = readingBodyRef.current;
      if (!scroller || !body) return;
      const target =
        body.querySelector<HTMLElement>(`[data-heading-line="${heading.line}"]`) ??
        body.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6")[index];
      if (!target) return;
      const targetTop =
        scroller.scrollTop +
        target.getBoundingClientRect().top -
        scroller.getBoundingClientRect().top -
        40;
      scroller.scrollTop = Math.max(0, targetTop);
      setRailSpy((prev) => ({ ...prev, activeHeadingIndex: index }));
      return;
    }

    const view = cmViewRef.current;
    if (!view) return;
    const ln = Math.max(1, Math.min(view.state.doc.lines, heading.line));
    const lineInfo = view.state.doc.line(ln);
    view.dispatch({
      selection: { anchor: lineInfo.from },
      effects: EditorView.scrollIntoView(lineInfo.from, { y: "start", yMargin: 48 }),
    });
    view.focus();
    setRailSpy((prev) => ({ ...prev, activeHeadingIndex: index }));
  }, []);

  const handleRename = useCallback(() => {
    onRename?.(docPathRef.current);
  }, [onRename]);

  // Delegated interactions inside Reading View (wikilinks, collapsible callouts, copy code)
  const handleReadingClick = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    if (!target) return;

    // 1. WikiLink navigation
    const linkEl = target.closest<HTMLElement>("a.mw-wikilink");
    if (linkEl) {
      event.preventDefault();
      const linkTarget = linkEl.getAttribute("data-wikilink-target") ?? "";
      const linkHeading = linkEl.getAttribute("data-wikilink-heading") || null;
      onOpenLinkRef.current?.(linkTarget, linkHeading, event.nativeEvent);
      return;
    }

    // 2. Collapsible callout toggle
    const calloutTitle = target.closest<HTMLElement>(".callout.is-collapsible > .callout-title");
    if (calloutTitle) {
      const callout = calloutTitle.parentElement;
      if (callout) {
        const collapsed = callout.classList.toggle("is-collapsed");
        calloutTitle.setAttribute("aria-expanded", String(!collapsed));
      }
      return;
    }

    // 3. Codeblock copy button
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

  const handleReadingKeyDown = useCallback((event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const target = event.target as HTMLElement | null;
    const calloutTitle = target?.closest<HTMLElement>(".callout.is-collapsible > .callout-title");
    if (!calloutTitle) return;
    event.preventDefault();
    const callout = calloutTitle.parentElement;
    if (callout) {
      const collapsed = callout.classList.toggle("is-collapsed");
      calloutTitle.setAttribute("aria-expanded", String(!collapsed));
    }
  }, []);

  const noteCssClasses = useMemo(
    () => cssClassesFromProps(frontmatterProps, noteDoc.meta.cssclasses),
    [frontmatterProps, noteDoc.meta.cssclasses],
  );

  const metadataPanel = useMemo(
    () => (
      <FrontmatterPanel
        notePath={noteDoc.path}
        properties={frontmatterProps}
        allProperties={allProperties}
        onChangeProperties={handleFrontmatterChange}
      />
    ),
    [noteDoc.path, frontmatterProps, allProperties, handleFrontmatterChange],
  );

  const rootClasses = [
    "ce-article",
    `mw-editor-mode-${activeMode}`,
    ...noteCssClasses,
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      className={rootClasses}
      data-testid="editorial-editor"
      data-editor-mode={activeMode}
      onKeyDown={handleContainerKeyDown}
    >
      {showRail && (
        <ArticleRail
          title={noteDoc.meta.title}
          notePath={noteDoc.path}
          headings={headings}
          activeHeadingIndex={railSpy.activeHeadingIndex}
          progress={railSpy.progress}
          onScrollTop={handleScrollTop}
          onSelectHeading={handleSelectHeading}
          onRename={onRename ? handleRename : undefined}
          honeycombSlot={honeycombSlot}
          localMapSlot={localMapSlot}
          metadataSlot={metadataPanel}
        />
      )}

      <div className="ce-article-main" ref={articleMainRef}>
        {activeMode === "live" ? (
          <div className="mw-cm-host" ref={cmHostRef} data-testid="cm6-host" />
        ) : (
          <div className="mw-reading-scroller" ref={readingScrollerRef} data-testid="reading-view">
            <h1
              className="mw-article-inline-title"
              onDoubleClick={onRename ? handleRename : undefined}
            >
              {noteDoc.meta.title}
            </h1>
            {!showRail && <div className="mw-article-inline-metadata">{metadataPanel}</div>}
            <article
              ref={readingBodyRef}
              className="mw-reading-body"
              onClick={handleReadingClick}
              onKeyDown={handleReadingKeyDown}
              dangerouslySetInnerHTML={{ __html: renderedDoc?.html ?? "" }}
            />
          </div>
        )}
      </div>
    </div>
  );
};
