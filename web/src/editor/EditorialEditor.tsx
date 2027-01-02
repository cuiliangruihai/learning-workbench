import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { EASING_CURVES, prefersReducedMotion, restoreFocus, useDialogFocus } from "@/design-system";
import { EditorToolbar } from "./EditorToolbar";
import { EditorSearch, searchExtension } from "./EditorSearch";
import { applyFormat } from "./formatting";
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
  videoPreviewUrl,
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
  toolbarHost?: HTMLElement | null;
  minimal?: boolean;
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
  toolbarHost,
  minimal = false,
  className,
}) {
  // Support controlled `mode` while also allowing standalone ⌘E toggle if `onModeChange` is omitted.
  const [uncontrolledMode, setUncontrolledMode] = useState<"live" | "reading">(mode);
  useEffect(() => {
    setUncontrolledMode(mode);
  }, [mode]);
  const activeMode = onModeChange ? mode : uncontrolledMode;

  const shell = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(!showRail);
  const [railPinned, setRailPinned] = useState(
    () =>
      showRail &&
      Boolean(
        noteDoc.meta.headings.length ||
        noteDoc.content.startsWith("---") ||
        honeycombSlot ||
        localMapSlot,
      ),
  );
  const [railOverlay, setRailOverlay] = useState(false);
  const [finding, setFinding] = useState(false);
  useEffect(() => {
    const el = shell.current;
    if (!el) return;
    const measure = () => {
      const narrow = !showRail || (el.clientWidth > 0 && el.clientWidth < 840);
      setCompact(narrow);
      if (!narrow) setRailOverlay(false);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [showRail]);
  useEffect(() => {
    setFinding(false);
    setRailOverlay(false);
  }, [activeMode, noteDoc.path]);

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
  const [reservedKeys, setReservedKeys] = useState(initialFm.reservedKeys);
  const rawYamlRef = useRef<string | null>(initialFm.rawYaml);

  const [headings, setHeadings] = useState<HeadingEntry[]>(() =>
    extractHeadingsFromMarkdown(noteDoc.content, initialFm),
  );
  const headingSigRef = useRef<string>(headingSignature(headings));

  const hasProperties = Object.keys(frontmatterProps).length > 0;
  const railOpen = minimal
    ? !compact && (headings.length > 0 || hasProperties)
    : compact
      ? railOverlay
      : railPinned;
  const [railSpy, setRailSpy] = useState<{ activeHeadingIndex: number; progress: number | null }>({
    activeHeadingIndex: headings.length > 0 ? 0 : -1,
    progress: minimal ? null : 0,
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
      setReservedKeys(fm.reservedKeys);
    }
    const nextHeadings = extractHeadingsFromMarkdown(content, fm);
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
      setReservedKeys(fm.reservedKeys);

      const nextHeadings = extractHeadingsFromMarkdown(noteDoc.content, fm);
      headingSigRef.current = headingSignature(nextHeadings);
      setHeadings(nextHeadings);
      setRailSpy({
        activeHeadingIndex: nextHeadings.length > 0 ? 0 : -1,
        progress: minimal ? null : 0,
      });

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
  }, [noteDoc.path, noteDoc.content, noteDoc.meta.headings, flushSave, minimal]);

  // Keep Reading View snapshot fresh whenever entering reading mode
  useEffect(() => {
    if (activeMode === "reading") {
      setReadingSnapshot(latestContentRef.current);
      syncDerivedMetadataIfChanged(latestContentRef.current);
    }
  }, [activeMode, syncDerivedMetadataIfChanged]);

  const articleMainRef = useRef<HTMLDivElement | null>(null);
  const floatingRailRef = useRef<HTMLElement | null>(null);
  const prevNotePathRef = useRef<string | null>(null);

  const restoreRailTrigger = useCallback(() => {
    const trigger = document.querySelector<HTMLElement>(
      '.ce-tools button[aria-label="目录和属性"]',
    );
    restoreFocus(trigger, cmViewRef.current?.contentDOM ?? articleMainRef.current);
  }, []);

  const closeRailOverlay = useCallback(() => {
    setRailOverlay(false);
    window.requestAnimationFrame(restoreRailTrigger);
  }, [restoreRailTrigger]);

  useDialogFocus({
    open: Boolean(compact && railOverlay && railOpen),
    containerRef: floatingRailRef,
    onClose: closeRailOverlay,
    trapFocus: true,
    closeOnEscape: false,
    restoreOnClose: false,
  });

  // GPU-composited note switch transition (keeps CM6 instance mounted)
  useEffect(() => {
    const nextPath = noteDoc.meta.path;
    const prevPath = prevNotePathRef.current;
    prevNotePathRef.current = nextPath;
    if (!prevPath || prevPath === nextPath) return;
    if (typeof window === "undefined") return;
    if (prefersReducedMotion()) return;
    const el = articleMainRef.current;
    if (!el || typeof el.animate !== "function") return;
    el.animate(
      [
        { opacity: 0.68, transform: "translate3d(0, 6px, 0) scale(0.996)" },
        { opacity: 1, transform: "translate3d(0, 0, 0) scale(1)" },
      ],
      { duration: 180, easing: EASING_CURVES.enter },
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

    const formatKeymap = keymap.of([
      { key: "Mod-b", run: (view) => applyFormat(view, "bold") },
      { key: "Mod-i", run: (view) => applyFormat(view, "italic") },
      {
        key: "Alt-Shift-l",
        preventDefault: true,
        run: (view) => applyFormat(view, "highlight"),
      },
    ]);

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
          applyFormat(view, "highlight");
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
        searchExtension,
        ...(minimal ? [] : [formatKeymap, macHighlightHandler]),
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
    minimal,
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
      const previous = latestContentRef.current;
      const before = splitFrontmatter(previous);
      // The editor may have newer YAML than the debounced properties panel.
      // Apply only the user's actual edit to that latest snapshot.
      const merged = { ...before.properties };
      for (const key of Object.keys(frontmatterProps)) {
        if (!Object.hasOwn(nextProps, key)) delete merged[key];
      }
      for (const [key, value] of Object.entries(nextProps)) {
        if (value !== frontmatterProps[key]) merged[key] = value;
      }
      const nextContent = updateFrontmatter(previous, merged);
      if (previous === nextContent) return;
      syncDerivedMetadataIfChanged(nextContent);
      const view = cmViewRef.current;
      if (view) {
        // Replace the header only. Map body selections past the changed prefix
        // even when the caret was at the very start of a new document.
        const to = view.state.doc.length - before.body.length;
        const normalized = nextContent.replace(/\r\n/g, "\n");
        const insert = normalized.slice(0, normalized.length - before.body.length);
        const changes = view.state.changes({ from: 0, to, insert });
        view.dispatch({
          changes,
          selection: view.state.selection.map(changes, 1),
          userEvent: "input.property",
        });
      } else {
        latestContentRef.current = nextContent;
        dirtyRef.current = true;
        setReadingSnapshot(nextContent);
        onChangeRef.current?.(nextContent, docPathRef.current);
        scheduleSave();
      }
    },
    [frontmatterProps, scheduleSave, syncDerivedMetadataIfChanged],
  );

  const deferMedia = Boolean(resolveAssetUrl);
  const renderedDoc = useMemo(() => {
    if (activeMode !== "reading") return null;
    return renderMarkdownToHtml(readingSnapshot, {
      notePath: noteDoc.path,
      resolveAssetUrl: deferMedia ? () => null : undefined,
    });
  }, [activeMode, readingSnapshot, noteDoc.path, deferMedia]);

  // Resolve each path once after commit. Keep the article, selection and media
  // players mounted when an individual asset becomes available.
  useEffect(() => {
    const body = readingBodyRef.current;
    if (!body || !renderedDoc?.assets.length || !resolveAssetUrl) return;

    type Media = HTMLImageElement | HTMLVideoElement | HTMLAudioElement;
    const byPath = new Map<string, Media[]>();
    for (const el of body.querySelectorAll<Media>("[data-asset-src]")) {
      const path = el.dataset.assetSrc!;
      const elements = byPath.get(path);
      if (elements) elements.push(el);
      else byPath.set(path, [el]);
    }

    let cancelled = false;
    const load = async (path: string, elements: Media[]) => {
      let url: string;
      try {
        url = await resolveAssetUrl(path, noteDoc.path);
      } catch {
        url = path;
      }
      if (cancelled) return;
      for (const el of elements) {
        el.src = el instanceof HTMLVideoElement ? videoPreviewUrl(url) : url;
        if (el instanceof HTMLImageElement && el.dataset.assetKind === "svg") {
          applyThemeReactiveSvg(el, url, isDarkRootTheme(), () => cancelled);
        }
      }
    };
    // Don't start file reads for a discarded commit (including StrictMode replay).
    queueMicrotask(() => {
      if (cancelled) return;
      for (const [path, elements] of byPath) void load(path, elements);
    });
    return () => {
      cancelled = true;
    };
  }, [renderedDoc, resolveAssetUrl, noteDoc.path]);

  useEffect(() => {
    if (!renderedDoc?.assets.length) return;
    const videos = readingBodyRef.current?.querySelectorAll("video");
    if (!videos) return;
    for (const v of videos) {
      const onLoaded = () => {
        if (v.currentTime === 0 && Number.isFinite(v.duration) && v.duration > 0.2) {
          try {
            v.currentTime = 0.1;
          } catch {
            // Ignore seek errors before the buffer is ready.
          }
        }
      };
      if (v.readyState >= 1) onLoaded();
      else v.addEventListener("loadedmetadata", onLoaded, { once: true });
    }
  }, [renderedDoc]);

  // Live widgets and resolved media apply the initial theme on load.
  useEffect(() => {
    const container = activeMode === "reading" ? readingBodyRef.current : cmHostRef.current;
    if (!container) return;
    let dark = isDarkRootTheme();
    let cancelled = false;
    const applyTheme = () => {
      for (const img of container.querySelectorAll<HTMLImageElement>(
        'img[data-asset-kind="svg"]',
      )) {
        const src = img.dataset.svgOrigSrc || img.getAttribute("src");
        if (src) applyThemeReactiveSvg(img, src, dark, () => cancelled);
      }
    };
    if (activeMode === "reading" && !deferMedia) applyTheme();
    const observer = new MutationObserver(() => {
      const next = isDarkRootTheme();
      if (next === dark) return;
      dark = next;
      applyTheme();
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [activeMode, renderedDoc, deferMedia]);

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
    if (!railOpen) return;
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
      const view = cmViewRef.current;
      const scrollTop = scroller.scrollTop;
      const origin = scroller.getBoundingClientRect().top;
      const editorTop = view ? view.documentTop - origin : 0;
      const next = computeScrollSpyState({
        scrollTop,
        scrollHeight: scroller.scrollHeight,
        clientHeight: scroller.clientHeight,
        headingOffsets: {
          length: view ? headings.length : readingHeadings.length,
          at(index) {
            if (!view)
              return { index, top: readingHeadings[index].getBoundingClientRect().top - origin };
            const doc = view.state.doc;
            const line = doc.line(Math.max(1, Math.min(doc.lines, headings[index].line)));
            return { index, top: editorTop + view.lineBlockAt(line.from).top };
          },
        },
        thresholdRatio: 0.4,
      });

      const progress =
        minimal && scroller.scrollHeight <= scroller.clientHeight + 1 ? null : next.progress;
      setRailSpy((prev) =>
        prev.activeHeadingIndex === next.activeIndex && prev.progress === progress
          ? prev
          : { activeHeadingIndex: next.activeIndex, progress },
      );
    };

    const scheduleSpy = () => {
      if (rafId === null) rafId = window.requestAnimationFrame(updateSpy);
    };

    const observer = new ResizeObserver(scheduleSpy);
    observer.observe(scroller);
    const content = readingBodyRef.current ?? cmViewRef.current?.contentDOM;
    if (content) observer.observe(content);
    scroller.addEventListener("scroll", scheduleSpy, { passive: true });
    // A background WebView can suspend animation frames until it becomes visible.
    if (minimal) updateSpy();
    else scheduleSpy();

    return () => {
      observer.disconnect();
      scroller.removeEventListener("scroll", scheduleSpy);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [activeMode, headings, renderedDoc?.html, railOpen, minimal]);

  // ArticleRail navigation actions
  const handleScrollTop = useCallback(() => {
    setRailOverlay(false);
    const scroller =
      activeModeRef.current === "reading"
        ? readingScrollerRef.current
        : (cmViewRef.current?.scrollDOM ?? null);
    scroller?.scrollTo({ top: 0 });
  }, []);

  const handleSelectHeading = useCallback((heading: HeadingEntry, index: number) => {
    setRailOverlay(false);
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
    const wasInert = Boolean(articleMainRef.current?.inert);
    view.focus();
    if (wasInert) {
      window.requestAnimationFrame(() => {
        cmViewRef.current?.focus();
      });
    }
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
      copyBtn.setAttribute("aria-label", "已复制代码");
      copyBtn.setAttribute("title", "已复制代码");
      window.setTimeout(() => {
        copyBtn.classList.remove("is-copied");
        copyBtn.setAttribute("aria-label", "复制代码");
        copyBtn.setAttribute("title", "复制代码");
      }, 1500);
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

  const editYaml = useCallback(() => {
    const view = cmViewRef.current;
    if (!view) return;
    view.dispatch({ selection: { anchor: 0 }, scrollIntoView: true });
    const wasInert = Boolean(articleMainRef.current?.inert);
    view.focus();
    if (wasInert) {
      window.requestAnimationFrame(() => {
        cmViewRef.current?.focus();
      });
    }
  }, []);

  const metadataPanel = useMemo(
    () => (
      <FrontmatterPanel
        notePath={noteDoc.path}
        properties={frontmatterProps}
        reservedKeys={reservedKeys}
        onEditSource={minimal ? editYaml : undefined}
        allProperties={allProperties}
        onChangeProperties={handleFrontmatterChange}
      />
    ),
    [
      noteDoc.path,
      frontmatterProps,
      reservedKeys,
      allProperties,
      handleFrontmatterChange,
      minimal,
      editYaml,
    ],
  );

  const rootClasses = [
    "ce-article",
    `mw-editor-mode-${activeMode}`,
    ...noteCssClasses,
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");

  const closeSearch = () => {
    setFinding(false);
    cmViewRef.current?.focus();
  };
  const tools = (
    <EditorToolbar
      key={activeMode}
      viewRef={cmViewRef}
      live={activeMode === "live"}
      railOpen={railOpen}
      toggleRail={() => (compact ? setRailOverlay(!railOverlay) : setRailPinned(!railPinned))}
      searchOpen={finding}
      toggleSearch={() => {
        setRailOverlay(false);
        if (finding) closeSearch();
        else setFinding(true);
      }}
    />
  );

  return (
    <div
      className="ce-editor-shell"
      ref={shell}
      onKeyDownCapture={(event) => {
        if (event.nativeEvent.isComposing) return;
        const childHandlesEscape =
          event.key === "Escape" &&
          (event.target as HTMLElement).closest(
            ".ce-tools:has(.ce-formats), .mw-prop-add-wrap, .ce-heading-filter:not(:placeholder-shown)",
          );
        if (event.key === "Escape" && (railOverlay || finding) && !childHandlesEscape) {
          event.preventDefault();
          event.stopPropagation();
          if (railOverlay) {
            closeRailOverlay();
          } else closeSearch();
        } else if (
          activeMode === "live" &&
          (event.metaKey || event.ctrlKey) &&
          event.key.toLowerCase() === "f"
        ) {
          event.preventDefault();
          event.stopPropagation();
          setRailOverlay(false);
          setFinding(true);
          const search = shell.current?.querySelector<HTMLInputElement>(".ce-find input");
          search?.focus();
          search?.select();
        }
      }}
    >
      {!minimal &&
        (toolbarHost ? (
          createPortal(tools, toolbarHost)
        ) : (
          <div className="ce-tools-row">{tools}</div>
        ))}
      {activeMode === "live" && finding && cmViewRef.current && (
        <EditorSearch view={cmViewRef.current} onClose={closeSearch} />
      )}
      <div
        className={rootClasses}
        data-testid="editorial-editor"
        data-editor-mode={activeMode}
        onKeyDown={handleContainerKeyDown}
      >
        {railOverlay && (
          <button
            type="button"
            aria-label="关闭目录和属性"
            tabIndex={-1}
            className="ce-backdrop"
            onClick={closeRailOverlay}
          />
        )}
        {railOpen && (
          <ArticleRail
            className={compact ? "ce-floating" : "ce-pinned"}
            isOverlay={Boolean(compact && railOverlay)}
            railRef={compact ? floatingRailRef : undefined}
            minimal={minimal}
            title={noteDoc.meta.title}
            notePath={noteDoc.path}
            headings={headings}
            activeHeadingIndex={railSpy.activeHeadingIndex}
            progress={minimal && !headings.length ? null : railSpy.progress}
            onScrollTop={handleScrollTop}
            onSelectHeading={handleSelectHeading}
            onRename={onRename ? handleRename : undefined}
            honeycombSlot={honeycombSlot}
            localMapSlot={localMapSlot}
            metadataSlot={!minimal || hasProperties ? metadataPanel : null}
          />
        )}

        <div
          className="ce-article-main"
          ref={articleMainRef}
          inert={Boolean(compact && railOverlay)}
        >
          {activeMode === "live" ? (
            <div className="mw-cm-host" ref={cmHostRef} data-testid="cm6-host" />
          ) : (
            <div
              className="mw-reading-scroller"
              ref={readingScrollerRef}
              data-testid="reading-view"
            >
              <h1
                className="mw-article-inline-title"
                onDoubleClick={onRename ? handleRename : undefined}
              >
                {noteDoc.meta.title}
              </h1>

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
    </div>
  );
};
