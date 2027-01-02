import EditorSurface, { preloadPreview } from "@/editor/EditorSurface";
import { EditorModeSwitch } from "@/editor/EditorModeSwitch";
import { trackEvent, type EditorMode } from "@/analytics";
import { useProjects } from "@/home/projects";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  BarChart3,
  BookOpen,
  BookOpenCheck,
  CheckSquare,
  ExternalLink,
  FilePlus,
  FileText,
  Filter,
  FolderOpen,
  FolderTree,
  GraduationCap,
  Link2,
  Maximize2,
  Minimize2,
  Moon,
  PanelLeft,
  PanelRight,
  Presentation,
  Search,
  SquareTerminal,
  Sun,
  X,
} from "lucide-react";
import {
  getBackend,
  isTauriRuntime,
  isWebFsSupported,
  MemoryBackendAdapter,
  type WorkbenchBackend,
} from "@/contracts/ipc";
import type { NoteDocument } from "@/contracts/types";
import {
  handleHorizontalRovingKeyDown,
  isCoarsePointer,
  restoreFocus,
  useDialogFocus,
  useSlidingIndicator,
  watchSystemTheme,
  type ThemeMode,
} from "@/design-system";
import { DEMO_VAULT_FILES, EnglishView, HomeView, useTodayTodos } from "@/home";
import { serviceOrigin } from "@/contracts/serviceOrigin";
import { IllustrationPage } from "@/illustration/IllustrationPage";
import type { TimelineViewState } from "@/home/TimelineAtlas";
import { usePractice } from "@/practice/usePractice";
import { useRemoteNavigation, type RemoteNavigationCommand } from "@/practice/useRemoteNavigation";
import type { InitialStrategyRequest } from "@/practice/PracticeView";
import { QuickOpenModal } from "@/shell/QuickOpenModal";
import { useDetachedEditor } from "@/shell/hooks/useDetachedEditor";
import { useToasts } from "@/shell/hooks/useToasts";
import { useVaultNotes } from "@/shell/hooks/useVaultNotes";
import { useWorkbenchAnalytics } from "@/shell/hooks/useWorkbenchAnalytics";
import { useWorkbenchShortcuts } from "@/shell/hooks/useWorkbenchShortcuts";
import { loadPanel } from "./loadPanel";

const TerminalDock = loadPanel(() =>
  import("@/terminal/TerminalDock").then((module) => module.TerminalDock),
);
const FolderBrowser = loadPanel(() =>
  import("@/shell/folder-browser").then((module) => module.FolderBrowser),
);
const PracticeView = loadPanel(() =>
  import("@/practice/PracticeView").then((module) => module.PracticeView),
);
const InsightsView = loadPanel(() =>
  import("@/insights/InsightsView").then((module) => module.InsightsView),
);
const BooksView = loadPanel(() => import("@/books/BooksView").then((module) => module.BooksView));

export interface AppProps {
  backend?: WorkbenchBackend;
  initialNotePath?: string | null;
}

type MainView = "home" | "practice" | "english" | "insights" | "books" | "editor" | "illustration";
type LeftTab = "files" | "search" | "filter";
type RightTab = "backlinks";

export function App({ backend: injectedBackend, initialNotePath = null }: AppProps) {
  const realBackend = useMemo(() => injectedBackend ?? getBackend(), [injectedBackend]);
  const demoBackend = useMemo(() => new MemoryBackendAdapter(DEMO_VAULT_FILES), []);
  // Start on clean realistic demo Home screen when launching interactively (no injected test backend/note).
  const [isDemoMode, setIsDemoMode] = useState<boolean>(() => !injectedBackend && !initialNotePath);
  const backend = isDemoMode ? demoBackend : realBackend;

  const [theme, setTheme] = useState<ThemeMode>(() =>
    typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light",
  );
  const [showVaultInput, setShowVaultInput] = useState(false);
  const [vaultPathDraft, setVaultPathDraft] = useState("");
  const [vaultInputError, setVaultInputError] = useState<string | null>(null);
  const [vaultOpening, setVaultOpening] = useState(false);
  const vaultModalRef = useRef<HTMLDivElement | null>(null);
  const vaultInputRef = useRef<HTMLInputElement | null>(null);
  const vaultInputId = useId();
  const vaultErrorId = useId();
  const sidebarSearchRef = useRef<HTMLInputElement | null>(null);
  const drawerRef = useRef<HTMLElement | null>(null);
  const drawerTriggerRef = useRef<HTMLButtonElement | null>(null);
  const tabbarRef = useRef<HTMLDivElement | null>(null);
  const drawerTabbarRef = useRef<HTMLDivElement | null>(null);
  const [narrowDrawerOverlay, setNarrowDrawerOverlay] = useState<boolean>(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(max-width: 1080px)").matches
      : false,
  );

  const [editorMode, setEditorMode] = useState<EditorMode>("live");
  const [leftOpen, setLeftOpen] = useState<boolean>(() => Boolean(injectedBackend));
  const [leftTab, setLeftTab] = useState<LeftTab>("files");
  const [rightOpen, setRightOpen] = useState<boolean>(() => Boolean(injectedBackend));
  const [rightTab, setRightTab] = useState<RightTab>("backlinks");
  const [mainView, setMainView] = useState<MainView>(() =>
    initialNotePath || injectedBackend ? "editor" : "home",
  );
  const [illustrationPageId, setIllustrationPageId] = useState<string | null>(null);
  const returnViewRef = useRef<Exclude<MainView, "illustration">>("home");
  const [englishInitialSkill, setEnglishInitialSkill] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [terminalOpen, setTerminalOpen] = useState<boolean>();
  const hideTerminal = useCallback(() => setTerminalOpen(false), []);
  const desktop = realBackend.kind === "tauri" && isTauriRuntime();
  const practice = usePractice(mainView === "practice" || mainView === "insights");
  const [practiceInitialSubject, setPracticeInitialSubject] = useState<string | null>(null);
  const [practiceInitialStrategy, setPracticeInitialStrategy] =
    useState<InitialStrategyRequest | null>(null);
  const [practiceNavRequest, setPracticeNavRequest] = useState<RemoteNavigationCommand | null>(
    null,
  );
  const strategyTokenRef = useRef(0);
  const projects = useProjects(mainView === "home" || mainView === "english" ? mainView : null);
  const todos = useTodayTodos(practice, projects.states.english, !injectedBackend);
  const [quickOpenVisible, setQuickOpenVisible] = useState(false);

  const mainViewRef = useRef<MainView>(mainView);
  const editorModeRef = useRef<EditorMode>(editorMode);
  const leftOpenRef = useRef(leftOpen);
  const leftTabRef = useRef<LeftTab>(leftTab);
  const timelineViewRef = useRef<TimelineViewState | null>(null);
  const railTopRef = useRef<HTMLDivElement | null>(null);
  const editorCursor = useRef({ path: "", anchor: 0, head: 0 });
  const leftTabsRef = useRef<HTMLElement | null>(null);
  const detachedWindowRef = useRef<Window | null>(null);
  const searchTextBridgeRef = useRef("");
  const searchHitsBridgeRef = useRef<import("@/contracts/types").SearchHit[]>([]);

  mainViewRef.current = mainView;
  editorModeRef.current = editorMode;
  leftOpenRef.current = leftOpen;
  leftTabRef.current = leftTab;

  const { toasts, notify } = useToasts();
  const english = projects.states.english;

  const {
    drawerOpenedAtRef,
    sidebarSearchSessionRef,
    markDrawerOpened,
    consumeDrawerDwellMs,
    flushSidebarSearch,
    trackEnglishOpened,
  } = useWorkbenchAnalytics({
    isDemoMode,
    english,
    remainingDueFsrs: todos.remainingDueFsrs,
    remainingManualCount: todos.remainingManualCount,
    manualDone: todos.manualDone,
    theme,
    mainView,
    leftOpenRef,
    leftTabRef,
    searchTextRef: searchTextBridgeRef,
    searchHitsRef: searchHitsBridgeRef,
  });

  const enterEditorView = useCallback(() => setMainView("editor"), []);
  const exitEditorView = useCallback(() => setMainView("home"), []);
  const ensureEditableMode = useCallback(() => {
    setEditorMode((cur) => (cur === "reading" ? "live" : cur));
  }, []);

  const vault = useVaultNotes({
    backend,
    realBackend,
    isDemoMode,
    setIsDemoMode,
    desktop,
    injectedBackend,
    initialNotePath,
    leftTab,
    detachedRef: detachedWindowRef,
    mainViewRef,
    drawerOpenedAtRef,
    drawerTriggerRef,
    sidebarSearchSessionRef,
    markDrawerOpened,
    setDrawerOpen,
    setShowVaultInput,
    onEnterEditorView: enterEditorView,
    onEnsureEditableMode: ensureEditableMode,
    notify,
  });

  searchTextBridgeRef.current = vault.searchText;
  searchHitsBridgeRef.current = vault.searchHits;

  const handleReturnDetachedSession = useCallback(
    (
      path: string,
      returned: { doc: NoteDocument; text: string; dirty: boolean; mode: EditorMode },
    ) => {
      vault.applyDetachedSessionReturn(path, returned, setEditorMode);
    },
    [vault],
  );

  const { moving, popOut } = useDetachedEditor({
    backend,
    detachedRef: detachedWindowRef,
    activeDocRef: vault.activeDocRef,
    draftContentRef: vault.draftContentRef,
    dirtyPathsRef: vault.dirtyPathsRef,
    editorModeRef,
    editorCursorRef: editorCursor,
    mainViewRef,
    setConflict: vault.setConflict,
    setDrawerOpen,
    onExitEditorView: exitEditorView,
    refreshMetadata: vault.refreshMetadata,
    onReturnSession: handleReturnDetachedSession,
    notify,
  });

  const handleRemoteNavigate = useCallback(
    (cmd: RemoteNavigationCommand) => {
      if (cmd.view === "illustration") {
        if (!cmd.pageId) return;
        if (mainViewRef.current !== "illustration") {
          returnViewRef.current = mainViewRef.current;
        }
        setIllustrationPageId(cmd.pageId);
        setMainView("illustration");
        return;
      }
      if (cmd.view === "practice") {
        setPracticeInitialSubject(null);
        setPracticeInitialStrategy(null);
        if (cmd.source && cmd.source !== practice.source) {
          void practice.switchSource(cmd.source, Boolean(cmd.refresh), true);
        } else if (cmd.refresh) {
          void practice.reload(true, true);
        }
        setPracticeNavRequest(cmd);
      }
      setMainView(cmd.view);
    },
    [practice],
  );

  const handleCloseIllustrationPage = useCallback(() => {
    const closingPageId = illustrationPageId;
    setIllustrationPageId(null);
    setMainView((cur) => (cur === "illustration" ? returnViewRef.current : cur));
    if (closingPageId && !injectedBackend) {
      void fetch(
        `${serviceOrigin}/api/practice/illustration?${new URLSearchParams({ pageId: closingPageId })}`,
        { method: "DELETE" },
      ).catch(() => {});
    }
  }, [illustrationPageId, injectedBackend]);

  useEffect(() => {
    if (mainView !== "illustration") {
      returnViewRef.current = mainView;
    }
  }, [mainView]);

  useRemoteNavigation(!injectedBackend, handleRemoteNavigate);

  const handleNavigationHandled = useCallback((id: string) => {
    setPracticeNavRequest((prev) => (prev?.id === id ? null : prev));
  }, []);

  const changeEditorMode = useCallback((next: EditorMode, surface: "drawer" | "fullscreen") => {
    const prev = editorModeRef.current;
    if (prev === next) return;
    editorModeRef.current = next;
    setEditorMode(next);
    trackEvent("editor_mode_changed", { from: prev, to: next, surface });
  }, []);

  const openQuickOpen = useCallback(() => setQuickOpenVisible(true), []);
  const dismissQuickOpen = useCallback(() => setQuickOpenVisible(false), []);

  const railHoverTimerRef = useRef<number | null>(null);
  const scheduleRailPreload = useCallback((fn: () => void) => {
    if (railHoverTimerRef.current !== null) window.clearTimeout(railHoverTimerRef.current);
    railHoverTimerRef.current = window.setTimeout(() => {
      railHoverTimerRef.current = null;
      fn();
    }, 120);
  }, []);
  const cancelRailPreload = useCallback(() => {
    if (railHoverTimerRef.current !== null) {
      window.clearTimeout(railHoverTimerRef.current);
      railHoverTimerRef.current = null;
    }
  }, []);

  useEffect(() => cancelRailPreload, [cancelRailPreload]);

  const prefetchPractice = useCallback(() => {
    void PracticeView.preload();
  }, []);
  const prefetchEnglish = useCallback(() => {
    void EnglishView.preload();
  }, []);
  const prefetchInsights = useCallback(() => {
    void InsightsView.preload();
  }, []);
  const prefetchBooks = useCallback(() => {
    void BooksView.preload();
  }, []);
  const prefetchNoteEditor = useCallback(() => {
    void preloadPreview();
  }, []);
  const prefetchFolderBrowser = useCallback(() => {
    void FolderBrowser.preload();
  }, []);

  const handleSelectLeftTab = useCallback(
    (nextTab: LeftTab) => {
      if (leftTab === nextTab) return;
      if (leftTab === "search") flushSidebarSearch("dismissed");
      if (nextTab === "search") {
        sidebarSearchSessionRef.current = { startedAt: performance.now(), interacted: false };
      }
      setLeftTab(nextTab);
      trackEvent("sidebar_tab_changed", { side: "left", tab: nextTab, open: true });
    },
    [flushSidebarSearch, leftTab, sidebarSearchSessionRef],
  );

  const handleSelectRightTab = useCallback(
    (nextTab: RightTab) => {
      if (rightTab === nextTab) return;
      setRightTab(nextTab);
      trackEvent("sidebar_tab_changed", { side: "right", tab: nextTab, open: true });
    },
    [rightTab],
  );

  // Sync theme attribute/classes on root element
  useEffect(() => watchSystemTheme(theme), [theme]);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mql = window.matchMedia("(max-width: 1080px)");
    const onChange = () => setNarrowDrawerOverlay(mql.matches);
    onChange();
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    if (mainView === "editor" && leftOpen && leftTab === "search" && !isCoarsePointer()) {
      sidebarSearchRef.current?.focus({ preventScroll: true });
    }
  }, [leftOpen, leftTab, mainView]);

  const closeDrawerWithTracking = useCallback(() => {
    const dwellMs = consumeDrawerDwellMs();
    setDrawerOpen(false);
    trackEvent("note_drawer_toggled", {
      open: false,
      fullscreen: false,
      has_note: Boolean(vault.activeDocRef.current),
      ...(dwellMs !== undefined ? { dwell_ms: dwellMs } : {}),
    });
  }, [consumeDrawerDwellMs, vault.activeDocRef]);

  useDialogFocus({
    open: showVaultInput,
    containerRef: vaultModalRef,
    initialFocusRef: vaultInputRef,
    onClose: () => {
      if (!vaultOpening) {
        setShowVaultInput(false);
        setVaultInputError(null);
      }
    },
    closeOnEscape: !vaultOpening,
  });

  useDialogFocus({
    open: mainView !== "editor" && drawerOpen && narrowDrawerOverlay,
    containerRef: drawerRef,
    fallbackFocusRef: drawerTriggerRef,
    onClose: closeDrawerWithTracking,
    trapFocus: true,
    closeOnEscape: true,
  });

  useWorkbenchShortcuts({
    desktop,
    detachedRef: detachedWindowRef,
    quickOpenVisible,
    showVaultInput,
    drawerOpen,
    mainViewRef,
    activePathRef: vault.activePathRef,
    draftContentRef: vault.draftContentRef,
    onToggleTerminal: useCallback(() => setTerminalOpen((open) => !open), []),
    onCreateNote: useCallback(() => void vault.handleCreateNote(), [vault]),
    onToggleQuickOpen: openQuickOpen,
    onDismissQuickOpen: dismissQuickOpen,
    onSaveNote: useCallback((content, path) => void vault.saveContent(content, path), [vault]),
    onCloseVaultInput: useCallback(() => setShowVaultInput(false), []),
    onCloseDrawer: closeDrawerWithTracking,
  });

  function chooseVault() {
    if (realBackend.kind === "web-fs") {
      void vault.handleOpenVault();
    } else {
      setVaultPathDraft(isDemoMode ? "" : (vault.vaultStats?.vaultRoot ?? ""));
      setVaultInputError(null);
      setShowVaultInput(true);
    }
  }

  const submitVaultPath = async (e: React.FormEvent) => {
    e.preventDefault();
    if (vaultOpening) return;
    const cleaned = vaultPathDraft.trim();
    if (!cleaned) {
      setVaultInputError("输入目录路径后再打开。");
      vaultInputRef.current?.focus();
      return;
    }
    setVaultInputError(null);
    setVaultOpening(true);
    try {
      await vault.handleOpenVault(cleaned);
    } finally {
      setVaultOpening(false);
    }
  };

  const isEditorView = mainView === "editor";
  const railGlider = useSlidingIndicator(railTopRef, mainView, {
    selector: ".mw-rail-btn.is-active",
  });
  const leftTabsGlider = useSlidingIndicator(
    leftTabsRef,
    isEditorView && leftOpen ? leftTab : null,
    { selector: "button.is-active", axis: "x" },
  );

  const handleStartPracticeFromHome = useCallback((subject?: string) => {
    setPracticeInitialSubject(subject ?? null);
    setPracticeInitialStrategy(null);
    setMainView("practice");
  }, []);

  const handleStartTodayFromHome = useCallback(() => {
    setPracticeInitialSubject(null);
    setPracticeInitialStrategy({ key: "today", token: ++strategyTokenRef.current });
    setMainView("practice");
  }, []);

  const handleOpenEnglishFromHome = useCallback(
    (skillKey?: string) => {
      trackEnglishOpened(skillKey ? "home_skill" : "home_card");
      setEnglishInitialSkill(skillKey ?? null);
      setMainView("english");
    },
    [trackEnglishOpened],
  );

  const handleSelectQuickOpenPath = useCallback(
    (path: string) => {
      setQuickOpenVisible(false);
      void vault.openNote(path);
    },
    [vault],
  );

  const handleToggleNoteDrawer = useCallback(() => {
    if (detachedWindowRef.current) {
      detachedWindowRef.current.focus();
      return;
    }
    if (mainView === "editor") {
      drawerOpenedAtRef.current = performance.now();
      setMainView("home");
      setDrawerOpen(true);
      trackEvent("note_drawer_toggled", {
        open: true,
        fullscreen: false,
        has_note: Boolean(vault.activeDoc),
      });
      return;
    }
    if (drawerOpen) {
      closeDrawerWithTracking();
      return;
    }
    drawerOpenedAtRef.current = performance.now();
    if (vault.activeDoc) {
      setDrawerOpen(true);
      trackEvent("note_drawer_toggled", { open: true, fullscreen: false, has_note: true });
    } else if (vault.notes.length > 0) {
      const preferred = vault.notes.find((n) => n.folder === "knowledge") ?? vault.notes[0];
      void vault.openNote(preferred.path, undefined, "drawer");
      trackEvent("note_drawer_toggled", { open: true, fullscreen: false, has_note: true });
    } else {
      setDrawerOpen(true);
      trackEvent("note_drawer_toggled", { open: true, fullscreen: false, has_note: false });
    }
  }, [closeDrawerWithTracking, drawerOpen, drawerOpenedAtRef, mainView, vault]);

  const popOutButton = vault.activeDoc &&
    !isTauriRuntime() &&
    location.protocol.startsWith("http") && (
      <button
        type="button"
        className="mw-icon-btn"
        aria-disabled={moving || !!vault.conflict || undefined}
        aria-busy={moving || undefined}
        onClick={() => {
          if (moving || vault.conflict || !vault.activeDoc) return;
          popOut(vault.activeDoc);
        }}
        title="拔到独立窗口"
        aria-label="拔到独立窗口"
      >
        <ExternalLink size={14} aria-hidden="true" />
      </button>
    );

  function renderEditor(doc: NoteDocument, surface: "fullscreen" | "drawer") {
    return (
      <EditorSurface
        key={doc.path}
        cursor={editorCursor.current}
        document={
          vault.dirtyPathsRef.current.has(doc.path)
            ? { ...doc, content: vault.draftContentRef.current }
            : doc
        }
        mode={editorMode}
        allProperties={vault.allProperties}
        onChange={vault.handleContentChange}
        onSave={vault.saveContent}
        onModeChange={(next) => changeEditorMode(next, surface)}
        onOpenLink={(target, from) => void vault.handleOpenWikiLink(target, from ?? undefined)}
        resolveAssetUrl={vault.resolveAssetUrl}
        showRail={surface === "fullscreen"}
      />
    );
  }

  return (
    <div className="mw-app" data-testid="editor-app">
      {/* Left Minimal Activity Rail: Primary flow on top, quiet MD utility tools on bottom */}
      <nav className="mw-rail" aria-label="主导航">
        <div
          ref={railTopRef}
          className={`mw-rail-group wb-sliding-track ${railGlider.visible ? "has-glider" : ""}`}
        >
          {railGlider.visible && (
            <span
              className={`mw-rail-glider wb-sliding-pill ${railGlider.animated ? "is-animated" : ""}`}
              style={railGlider.style}
              aria-hidden="true"
            />
          )}
          <button
            type="button"
            className={`mw-rail-btn ${mainView === "home" ? "is-active" : ""}`}
            onClick={() => setMainView("home")}
            title="首页"
            aria-label="首页"
            aria-current={mainView === "home" ? "page" : undefined}
          >
            <CheckSquare size={18} />
          </button>
          <button
            type="button"
            className={`mw-rail-btn ${mainView === "practice" ? "is-active" : ""}`}
            onPointerEnter={() => scheduleRailPreload(prefetchPractice)}
            onPointerLeave={cancelRailPreload}
            onPointerDown={prefetchPractice}
            onClick={() => {
              setPracticeInitialSubject(null);
              setPracticeInitialStrategy(null);
              setMainView("practice");
            }}
            title="统一练习"
            aria-label="统一练习"
            aria-current={mainView === "practice" ? "page" : undefined}
            data-testid="nav-practice"
          >
            <GraduationCap size={18} />
          </button>
          <button
            type="button"
            className={`mw-rail-btn ${mainView === "english" ? "is-active" : ""}`}
            onPointerEnter={() => scheduleRailPreload(prefetchEnglish)}
            onPointerLeave={cancelRailPreload}
            onPointerDown={prefetchEnglish}
            onClick={() => {
              setEnglishInitialSkill(null);
              if (mainView !== "english") trackEnglishOpened("rail");
              setMainView("english");
            }}
            title="英语练习"
            aria-label="英语练习"
            aria-current={mainView === "english" ? "page" : undefined}
          >
            <BookOpenCheck size={18} />
          </button>
          <button
            type="button"
            className={`mw-rail-btn ${mainView === "insights" ? "is-active" : ""}`}
            onPointerEnter={() => scheduleRailPreload(prefetchInsights)}
            onPointerLeave={cancelRailPreload}
            onPointerDown={prefetchInsights}
            onClick={() => setMainView("insights")}
            title="学习概览"
            aria-label="学习概览"
            aria-current={mainView === "insights" ? "page" : undefined}
            data-testid="nav-insights"
          >
            <BarChart3 size={18} />
          </button>
          <button
            type="button"
            className={`mw-rail-btn ${mainView === "books" ? "is-active" : ""}`}
            onPointerEnter={() => scheduleRailPreload(prefetchBooks)}
            onPointerLeave={cancelRailPreload}
            onPointerDown={prefetchBooks}
            onClick={() => setMainView("books")}
            title="书架"
            aria-label="书架"
            aria-current={mainView === "books" ? "page" : undefined}
            data-testid="nav-books"
          >
            <BookOpen size={18} />
          </button>
          {illustrationPageId && (
            <button
              type="button"
              className={`mw-rail-btn ${mainView === "illustration" ? "is-active" : ""}`}
              onClick={() => setMainView("illustration")}
              title="临时图解"
              aria-label="临时图解"
              aria-current={mainView === "illustration" ? "page" : undefined}
              data-testid="nav-illustration"
            >
              <Presentation size={18} />
            </button>
          )}
        </div>

        <div className="mw-rail-group mw-rail-bottom">
          {desktop && (
            <button
              type="button"
              className={terminalOpen ? "mw-rail-btn is-active is-drawer-active" : "mw-rail-btn"}
              title="终端（Ctrl + `）"
              aria-label="终端"
              aria-pressed={!!terminalOpen}
              onClick={() => setTerminalOpen((open) => !open)}
            >
              <SquareTerminal size={17} />
            </button>
          )}
          <button
            type="button"
            className="mw-rail-btn"
            onClick={openQuickOpen}
            title="快速切换笔记（⌘P）"
            aria-label="快速切换笔记"
          >
            <Search size={17} />
          </button>
          <button
            ref={drawerTriggerRef}
            type="button"
            className={`mw-rail-btn ${isEditorView || drawerOpen ? "is-active" : ""} ${!isEditorView && drawerOpen ? "is-drawer-active" : ""}`}
            onPointerEnter={() => scheduleRailPreload(prefetchNoteEditor)}
            onPointerLeave={cancelRailPreload}
            onPointerDown={prefetchNoteEditor}
            onClick={handleToggleNoteDrawer}
            title={!isEditorView && drawerOpen ? "收起笔记抽屉" : "打开笔记抽屉"}
            aria-label="笔记抽屉"
            aria-pressed={isEditorView || drawerOpen}
            data-testid="open-md-editor-icon"
          >
            <FileText size={17} />
            {vault.hasDirtyNotes && <span className="mw-rail-dot" aria-hidden="true" />}
          </button>
          <button
            type="button"
            className="mw-rail-btn"
            onClick={() => {
              const next = theme === "dark" ? "light" : "dark";
              setTheme(next);
              trackEvent("theme_toggled", { theme: next });
            }}
            title={theme === "dark" ? "切换到浅色主题" : "切换到深色主题"}
            aria-label={theme === "dark" ? "切换到浅色主题" : "切换到深色主题"}
          >
            <span key={theme} className="mw-theme-icon" aria-hidden="true">
              {theme === "dark" ? <Sun size={17} /> : <Moon size={17} />}
            </span>
          </button>
        </div>
      </nav>

      {/* Main Stage */}
      <div className="mw-stage">
        {isEditorView && (
          <header className="mw-topbar">
            <div className="mw-topbar-group">
              <button
                type="button"
                className={`mw-icon-btn ${leftOpen ? "is-active" : ""}`}
                onClick={() => {
                  const nextOpen = !leftOpen;
                  if (!nextOpen && leftTab === "search") {
                    flushSidebarSearch("dismissed");
                  } else if (nextOpen && leftTab === "search") {
                    sidebarSearchSessionRef.current = {
                      startedAt: performance.now(),
                      interacted: false,
                    };
                  }
                  setLeftOpen(nextOpen);
                  trackEvent("sidebar_tab_changed", {
                    side: "left",
                    tab: leftTab,
                    open: nextOpen,
                  });
                }}
                title={leftOpen ? "收起侧边栏" : "展开侧边栏"}
                aria-label={leftOpen ? "收起侧边栏" : "展开侧边栏"}
                aria-pressed={leftOpen}
              >
                <PanelLeft size={16} />
              </button>
              <button
                type="button"
                className="mw-topbar-btn"
                onClick={chooseVault}
                title={isDemoMode || !vault.vaultStats ? "打开笔记目录" : "切换笔记目录"}
              >
                <FolderOpen size={15} />
                <span>
                  {isDemoMode
                    ? "打开笔记目录"
                    : vault.vaultStats
                      ? vault.vaultStats.vaultRoot.split("/").pop() || "切换目录"
                      : "打开笔记目录"}
                </span>
              </button>
              {vault.vaultStats && (
                <button
                  type="button"
                  className="mw-icon-btn"
                  onClick={() => void vault.handleCreateNote()}
                  title="新建笔记（⌘N）"
                  aria-label="新建笔记"
                >
                  <FilePlus size={16} />
                </button>
              )}
            </div>

            <button
              type="button"
              className="mw-quick-trigger"
              onClick={openQuickOpen}
              title="快速切换笔记（⌘P）"
            >
              <Search size={13} />
              <span>快速切换笔记…</span>
              <kbd>⌘P</kbd>
            </button>

            <div className="mw-topbar-group">
              {vault.activeDoc && (
                <EditorModeSwitch
                  mode={editorMode}
                  onChange={(mode) => changeEditorMode(mode, "fullscreen")}
                />
              )}
              {popOutButton}
              {vault.activeDoc && <span className="mw-topbar-divider" aria-hidden="true" />}
              <button
                type="button"
                className="mw-icon-btn"
                onClick={() => {
                  drawerOpenedAtRef.current = performance.now();
                  setMainView("home");
                  setDrawerOpen(true);
                  trackEvent("note_drawer_toggled", {
                    open: true,
                    fullscreen: false,
                    has_note: Boolean(vault.activeDoc),
                  });
                }}
                title="收起为右侧抽屉"
                aria-label="收起为右侧抽屉"
                data-testid="collapse-editor-to-drawer"
              >
                <Minimize2 size={15} />
              </button>
              <button
                type="button"
                className={`mw-icon-btn ${rightOpen ? "is-active" : ""}`}
                onClick={() => {
                  const nextOpen = !rightOpen;
                  setRightOpen(nextOpen);
                  trackEvent("sidebar_tab_changed", {
                    side: "right",
                    tab: rightTab,
                    open: nextOpen,
                  });
                }}
                title={rightOpen ? "收起反向链接面板" : "展开反向链接面板"}
                aria-label={rightOpen ? "收起反向链接面板" : "展开反向链接面板"}
                aria-pressed={rightOpen}
              >
                <PanelRight size={16} />
              </button>
            </div>
          </header>
        )}

        <div className="mw-stage-body">
          <div className="mw-main" inert={!isEditorView && drawerOpen && narrowDrawerOverlay}>
            {isEditorView && leftOpen && (
              <aside className="mw-sidebar mw-sidebar-left">
                <nav
                  ref={leftTabsRef}
                  className={`mw-sidebar-tabs wb-sliding-track ${leftTabsGlider.visible ? "has-glider" : ""}`}
                  aria-label="笔记侧边栏"
                >
                  {leftTabsGlider.visible && (
                    <span
                      className={`mw-sidebar-tab-glider wb-sliding-pill ${leftTabsGlider.animated ? "is-animated" : ""}`}
                      style={leftTabsGlider.style}
                      aria-hidden="true"
                    />
                  )}
                  <button
                    type="button"
                    className={leftTab === "files" ? "is-active" : ""}
                    aria-pressed={leftTab === "files"}
                    onClick={() => handleSelectLeftTab("files")}
                  >
                    <FolderTree size={14} aria-hidden="true" />
                    <span>文件</span>
                  </button>
                  <button
                    type="button"
                    className={leftTab === "search" ? "is-active" : ""}
                    aria-pressed={leftTab === "search"}
                    onClick={() => handleSelectLeftTab("search")}
                  >
                    <Search size={14} aria-hidden="true" />
                    <span>搜索</span>
                  </button>
                  <button
                    type="button"
                    className={leftTab === "filter" ? "is-active" : ""}
                    aria-pressed={leftTab === "filter"}
                    onClick={() => handleSelectLeftTab("filter")}
                  >
                    <Filter size={14} aria-hidden="true" />
                    <span>筛选</span>
                  </button>
                </nav>

                <div className="mw-sidebar-body">
                  {!vault.vaultStats ? (
                    <div className="mw-empty-side">
                      <p>尚未打开笔记目录</p>
                      {backend.kind === "web-fs" && !isWebFsSupported() && (
                        <p className="mw-muted">
                          当前浏览器不支持打开本地目录，改用 Chrome、Edge 或桌面版。
                        </p>
                      )}
                    </div>
                  ) : leftTab === "files" ? (
                    <FolderBrowser
                      folderPath={vault.folderPath}
                      activeNotePath={vault.activePath}
                      backend={backend}
                      onNavigate={vault.setFolderPath}
                      onOpenNote={(p, m) => void vault.openNote(p, m)}
                      onRenameRequest={vault.handleRenameEntry}
                      onDeleted={(p) => {
                        vault.closeTab(p);
                        void vault.refreshMetadata();
                      }}
                      onNotify={notify}
                    />
                  ) : leftTab === "search" ? (
                    <div className="mw-search-panel">
                      <input
                        ref={sidebarSearchRef}
                        type="search"
                        className="mw-search-input"
                        aria-label="搜索笔记"
                        placeholder="搜索笔记…"
                        autoComplete="off"
                        value={vault.searchText}
                        onChange={(e) => {
                          if (!sidebarSearchSessionRef.current) {
                            sidebarSearchSessionRef.current = {
                              startedAt: performance.now(),
                              interacted: true,
                            };
                          } else {
                            sidebarSearchSessionRef.current.interacted = true;
                          }
                          vault.searchTextRef.current = e.target.value;
                          vault.setSearchText(e.target.value);
                        }}
                      />
                      <div className="mw-result-list">
                        {vault.searchHits.map((hit) => (
                          <button
                            key={hit.path}
                            type="button"
                            className={`mw-result-item ${hit.path === vault.activePath ? "is-active" : ""}`}
                            onClick={() => {
                              if (!sidebarSearchSessionRef.current) {
                                sidebarSearchSessionRef.current = {
                                  startedAt: performance.now(),
                                  interacted: true,
                                };
                              }
                              flushSidebarSearch("opened");
                              sidebarSearchSessionRef.current = {
                                startedAt: performance.now(),
                                interacted: false,
                              };
                              void vault.openNote(hit.path);
                            }}
                          >
                            <div className="mw-result-title">{hit.title}</div>
                            <div className="mw-result-path">{hit.path}</div>
                            {hit.snippet && <div className="mw-result-snippet">{hit.snippet}</div>}
                          </button>
                        ))}
                        {vault.searchHits.length === 0 && (
                          <p className="mw-muted mw-pad">没有匹配的笔记</p>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="mw-filter-panel">
                      <div className="mw-filter-section">
                        <div className="mw-section-head">
                          <span>标签</span>
                          {vault.selectedTag && (
                            <button
                              type="button"
                              className="mw-link-btn"
                              aria-label="清除标签筛选"
                              onClick={() => vault.setSelectedTag(null)}
                            >
                              清除
                            </button>
                          )}
                        </div>
                        <div className="mw-chip-wrap">
                          {vault.tagCounts.slice(0, 60).map(([tag, count]) => (
                            <button
                              key={tag}
                              type="button"
                              aria-pressed={vault.selectedTag === tag}
                              className={`mw-chip ${vault.selectedTag === tag ? "is-active" : ""}`}
                              onClick={() =>
                                vault.setSelectedTag((cur) => (cur === tag ? null : tag))
                              }
                            >
                              #{tag} <em>{count}</em>
                            </button>
                          ))}
                          {vault.tagCounts.length === 0 && (
                            <span className="mw-muted">暂无标签</span>
                          )}
                        </div>
                      </div>

                      <div className="mw-filter-section">
                        <div className="mw-section-head">
                          <span>属性</span>
                          {vault.selectedProp && (
                            <button
                              type="button"
                              className="mw-link-btn"
                              aria-label="清除属性筛选"
                              onClick={() => vault.setSelectedProp(null)}
                            >
                              清除
                            </button>
                          )}
                        </div>
                        <div className="mw-chip-wrap">
                          {vault.allProperties.map((prop) => (
                            <button
                              key={prop}
                              type="button"
                              aria-pressed={vault.selectedProp === prop}
                              className={`mw-chip ${vault.selectedProp === prop ? "is-active" : ""}`}
                              onClick={() =>
                                vault.setSelectedProp((cur) => (cur === prop ? null : prop))
                              }
                            >
                              {prop}
                            </button>
                          ))}
                          {vault.allProperties.length === 0 && (
                            <span className="mw-muted">暂无属性</span>
                          )}
                        </div>
                      </div>

                      <div className="mw-filter-section">
                        <div className="mw-section-head">
                          <span>
                            {vault.hasActiveFilter
                              ? `匹配笔记（${vault.filteredNotes.length}）`
                              : `全部笔记（${vault.filteredNotes.length}）`}
                          </span>
                        </div>
                        <div className="mw-result-list">
                          {vault.filteredNotes.slice(0, 120).map((note) => (
                            <button
                              key={note.path}
                              type="button"
                              className={`mw-result-item ${note.path === vault.activePath ? "is-active" : ""}`}
                              onClick={() => void vault.openNote(note.path)}
                            >
                              <div className="mw-result-title">{note.title}</div>
                              <div className="mw-result-path">{note.folder || "/"}</div>
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </aside>
            )}

            {/* Editor Workspace */}
            <section className="mw-editor-area">
              {isEditorView && vault.tabs.length > 0 && (
                <div
                  ref={tabbarRef}
                  className="mw-tabbar"
                  role="tablist"
                  aria-label="已打开笔记"
                  onKeyDown={(e) =>
                    handleHorizontalRovingKeyDown(e, tabbarRef.current, '[role="tab"]', (idx) => {
                      const next = vault.tabs[idx];
                      if (next) void vault.openNote(next.path);
                    })
                  }
                >
                  {vault.tabs.map((tab) => (
                    <div
                      key={tab.path}
                      className={`mw-tab ${tab.path === vault.activePath ? "is-active" : ""}`}
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={tab.path === vault.activePath}
                        tabIndex={tab.path === vault.activePath ? 0 : -1}
                        className="mw-tab-btn"
                        onClick={() => void vault.openNote(tab.path)}
                      >
                        <span className="mw-tab-title">
                          {tab.dirty && <span className="mw-dirty-dot" aria-label="未保存" />}
                          {tab.title}
                        </span>
                      </button>
                      <button
                        type="button"
                        className="mw-tab-close"
                        onClick={() => vault.closeTab(tab.path, tabbarRef.current)}
                        aria-label={`关闭 ${tab.title}`}
                      >
                        <X size={12} aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {vault.conflict && vault.conflict.path === vault.activePath && (
                <div className="mw-conflict-bar" role="alert">
                  <AlertTriangle size={15} />
                  <span>此文件已在外部修改，与当前未保存改动冲突。</span>
                  <div className="mw-conflict-actions">
                    <button type="button" onClick={vault.resolveConflictDisk}>
                      改用外部版本
                    </button>
                    <button type="button" onClick={vault.resolveConflictLocal}>
                      保留当前改动
                    </button>
                  </div>
                </div>
              )}

              <div className="mw-editor-surface">
                <div key={mainView} className="mw-view-stage">
                  {mainView === "english" ? (
                    <EnglishView
                      project={projects.states.english}
                      initialSkill={englishInitialSkill}
                      onInitialSkillHandled={() => setEnglishInitialSkill(null)}
                      onBackHome={() => {
                        setEnglishInitialSkill(null);
                        setMainView("home");
                      }}
                      onRefreshSummary={() => void projects.refresh(false, "manual")}
                      onTrackRefresh={() => void projects.recordManualRefresh("english")}
                    />
                  ) : mainView === "insights" ? (
                    <InsightsView
                      practice={{
                        source: practice.source,
                        data: practice.data,
                        loading: practice.loading,
                        error: practice.error,
                        onSwitchSource: practice.switchSource,
                        onRetry: () => void practice.reload(true),
                      }}
                    />
                  ) : mainView === "books" ? (
                    <BooksView />
                  ) : mainView === "illustration" && illustrationPageId ? (
                    <IllustrationPage
                      pageId={illustrationPageId}
                      onClose={handleCloseIllustrationPage}
                    />
                  ) : mainView === "practice" ? (
                    <PracticeView
                      key={practice.scopeId}
                      practice={practice}
                      initialSubject={practiceInitialSubject}
                      initialStrategy={practiceInitialStrategy}
                      navigationRequest={practiceNavRequest}
                      onInitialStrategyHandled={() => setPracticeInitialStrategy(null)}
                      onNavigationHandled={handleNavigationHandled}
                      onOpenWorkbenchNote={(notePath, title) => {
                        const match = vault.notesRef.current.find(
                          (n) => n.path === notePath || n.title === title,
                        );
                        void vault.openNote(match ? match.path : notePath, undefined, "drawer");
                      }}
                    />
                  ) : mainView === "home" || !vault.activeDoc ? (
                    <HomeView
                      practice={practice}
                      todos={todos}
                      projects={projects}
                      timelineViewRef={timelineViewRef}
                      onPrefetchPractice={prefetchPractice}
                      onPrefetchEnglish={prefetchEnglish}
                      onStartPractice={handleStartPracticeFromHome}
                      onStartToday={handleStartTodayFromHome}
                      onOpenEnglish={handleOpenEnglishFromHome}
                    />
                  ) : (
                    renderEditor(vault.activeDoc, "fullscreen")
                  )}
                </div>
              </div>
            </section>

            {/* Right Backlinks Sidebar (only in fullscreen MD editor view) */}
            {isEditorView && rightOpen && (
              <aside className="mw-sidebar mw-sidebar-right">
                <nav className="mw-sidebar-tabs" aria-label="反向链接面板">
                  <button
                    type="button"
                    className="is-active"
                    onClick={() => handleSelectRightTab("backlinks")}
                  >
                    <Link2 size={13} />
                    <span>反向链接（{vault.backlinks.length}）</span>
                  </button>
                </nav>
                <div className="mw-sidebar-body">
                  {!vault.activeDoc || vault.backlinks.length === 0 ? (
                    <p className="mw-muted mw-pad">暂无反向链接</p>
                  ) : (
                    <div className="mw-result-list">
                      {vault.backlinks.map((bl, idx) => (
                        <button
                          key={`${bl.path}:${bl.line}:${idx}`}
                          type="button"
                          className="mw-result-item"
                          onClick={() => void vault.openNote(bl.path, undefined, "fullscreen")}
                        >
                          <div className="mw-result-title">{bl.title}</div>
                          <div className="mw-result-path">
                            {bl.path} · 第 {bl.line} 行
                          </div>
                          {bl.snippet && <div className="mw-result-snippet">{bl.snippet}</div>}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </aside>
            )}
          </div>

          {/* Two-Stage Right Slide-Over Markdown Note Drawer */}
          {!isEditorView && drawerOpen && (
            <aside
              ref={drawerRef}
              tabIndex={-1}
              className="mw-note-drawer"
              data-testid="note-drawer"
              role={narrowDrawerOverlay ? "dialog" : undefined}
              aria-modal={narrowDrawerOverlay ? true : undefined}
              aria-label="笔记抽屉"
            >
              <header className="mw-drawer-header">
                <div className="mw-drawer-title-group">
                  <FileText size={14} className="mw-drawer-icon" />
                  <span className="mw-drawer-title" title={vault.activeDoc?.path ?? ""}>
                    {vault.activeDoc ? vault.activeDoc.meta.title : "笔记"}
                  </span>
                  {vault.activePath &&
                    vault.tabs.find((t) => t.path === vault.activePath)?.dirty && (
                      <span className="mw-dirty-dot" aria-label="未保存" />
                    )}
                </div>

                <div className="mw-drawer-actions">
                  <button
                    type="button"
                    className="mw-topbar-btn"
                    onClick={chooseVault}
                    title={isDemoMode ? "打开笔记目录" : "切换笔记目录"}
                    data-testid="drawer-choose-vault"
                  >
                    <FolderOpen size={14} />
                    <span>{isDemoMode ? "打开笔记目录" : "切换目录"}</span>
                  </button>
                  <button
                    type="button"
                    className="mw-icon-btn"
                    onClick={() => void vault.handleCreateNote()}
                    title="新建笔记（⌘N）"
                    aria-label="新建笔记"
                  >
                    <FilePlus size={15} />
                  </button>
                  {vault.activeDoc && (
                    <EditorModeSwitch
                      compact
                      mode={editorMode}
                      onChange={(mode) => changeEditorMode(mode, "drawer")}
                    />
                  )}
                  {popOutButton}
                  <span className="mw-drawer-divider" aria-hidden="true" />
                  <button
                    type="button"
                    className="mw-icon-btn"
                    onPointerDown={prefetchFolderBrowser}
                    onClick={() => {
                      const dwellMs = consumeDrawerDwellMs();
                      setDrawerOpen(false);
                      setMainView("editor");
                      trackEvent("note_drawer_toggled", {
                        open: true,
                        fullscreen: true,
                        has_note: Boolean(vault.activeDoc || vault.notes.length > 0),
                        ...(dwellMs !== undefined ? { dwell_ms: dwellMs } : {}),
                      });
                      if (!vault.activeDoc && vault.notes.length > 0) {
                        void vault.openNote(vault.notes[0].path, undefined, "fullscreen");
                      }
                    }}
                    title="展开全屏编辑"
                    aria-label="展开全屏编辑"
                    data-testid="expand-editor-fullscreen"
                  >
                    <Maximize2 size={14} />
                  </button>
                  <button
                    type="button"
                    className="mw-icon-btn"
                    onClick={() => {
                      closeDrawerWithTracking();
                      window.requestAnimationFrame(() => restoreFocus(drawerTriggerRef.current));
                    }}
                    title="收起笔记抽屉（Esc）"
                    aria-label="收起笔记抽屉"
                    data-testid="close-note-drawer"
                  >
                    <X size={15} aria-hidden="true" />
                  </button>
                </div>
              </header>

              {vault.tabs.length > 1 && (
                <div
                  ref={drawerTabbarRef}
                  className="mw-drawer-tabs"
                  role="tablist"
                  aria-label="抽屉笔记标签"
                  onKeyDown={(e) =>
                    handleHorizontalRovingKeyDown(
                      e,
                      drawerTabbarRef.current,
                      '[role="tab"]',
                      (idx) => {
                        const next = vault.tabs[idx];
                        if (next) void vault.openNote(next.path, undefined, "drawer");
                      },
                    )
                  }
                >
                  {vault.tabs.map((tab) => (
                    <div
                      key={tab.path}
                      className={`mw-tab ${tab.path === vault.activePath ? "is-active" : ""}`}
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={tab.path === vault.activePath}
                        tabIndex={tab.path === vault.activePath ? 0 : -1}
                        className="mw-tab-btn"
                        onClick={() => void vault.openNote(tab.path, undefined, "drawer")}
                      >
                        <span className="mw-tab-title">
                          {tab.dirty && <span className="mw-dirty-dot" aria-label="未保存" />}
                          {tab.title}
                        </span>
                      </button>
                      <button
                        type="button"
                        className="mw-tab-close"
                        onClick={() => vault.closeTab(tab.path, drawerTabbarRef.current)}
                        aria-label={`关闭 ${tab.title}`}
                      >
                        <X size={11} aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <div className="mw-drawer-body">
                {!vault.activeDoc ? (
                  <div className="mw-drawer-empty">
                    <div className="mw-drawer-empty-icon" aria-hidden="true">
                      <FileText size={22} />
                    </div>
                    <button
                      type="button"
                      className="mw-primary-btn"
                      onClick={() => void vault.handleCreateNote()}
                    >
                      <FilePlus size={15} />
                      <span>新建笔记</span>
                    </button>
                  </div>
                ) : (
                  renderEditor(vault.activeDoc, "drawer")
                )}
              </div>
            </aside>
          )}
        </div>
      </div>

      {desktop && terminalOpen !== undefined && (
        <TerminalDock open={terminalOpen} onHide={hideTerminal} />
      )}

      {/* Quick Open Modal */}
      <QuickOpenModal
        open={quickOpenVisible}
        backend={backend}
        vaultStats={vault.vaultStats}
        onDismiss={dismissQuickOpen}
        onSelectPath={handleSelectQuickOpenPath}
      />

      {/* Desktop Vault Path Modal */}
      {showVaultInput && (
        <div
          className="mw-modal-backdrop"
          onClick={() => {
            if (!vaultOpening) {
              setShowVaultInput(false);
              setVaultInputError(null);
            }
          }}
        >
          <div
            ref={vaultModalRef}
            tabIndex={-1}
            className="mw-quick-modal mw-vault-modal"
            role="dialog"
            aria-modal="true"
            aria-label="打开笔记目录"
            onClick={(e) => e.stopPropagation()}
          >
            <h3>打开笔记目录</h3>
            <form noValidate onSubmit={(e) => void submitVaultPath(e)}>
              <label htmlFor={vaultInputId} className="wb-sr-only">
                目录路径
              </label>
              <input
                ref={vaultInputRef}
                id={vaultInputId}
                type="text"
                className="mw-quick-input"
                placeholder="/Users/you/my_world"
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                value={vaultPathDraft}
                readOnly={vaultOpening}
                aria-invalid={vaultInputError ? true : undefined}
                aria-describedby={vaultErrorId}
                onChange={(e) => {
                  const next = e.target.value;
                  setVaultPathDraft(next);
                  if (vaultInputError && next.trim()) setVaultInputError(null);
                }}
                onBlur={() => {
                  if (!vaultPathDraft.trim()) setVaultInputError("输入目录路径后再打开。");
                }}
              />
              <p
                id={vaultErrorId}
                className={`wb-field-feedback${vaultInputError ? " is-error" : ""}`}
                role={vaultInputError ? "alert" : undefined}
              >
                {vaultInputError ?? ""}
              </p>
              <div className="mw-vault-modal-actions">
                <button
                  type="button"
                  className="mw-secondary-btn"
                  aria-disabled={vaultOpening || undefined}
                  onClick={() => {
                    if (!vaultOpening) {
                      setShowVaultInput(false);
                      setVaultInputError(null);
                    }
                  }}
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="mw-primary-btn"
                  aria-disabled={vaultOpening || undefined}
                  aria-busy={vaultOpening || undefined}
                >
                  <span className={`wb-btn-label-stack${vaultOpening ? " is-pending" : ""}`}>
                    <span className="wb-btn-label-idle">打开目录</span>
                    {vaultOpening && <span className="wb-btn-spinner" aria-hidden="true" />}
                  </span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Toast Stack */}
      {vault.vaultError && !isDemoMode && (
        <div className="mw-error-banner" role="alert">
          {vault.vaultError}
        </div>
      )}
      <div className="mw-toast-stack" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`mw-toast is-${t.tone}`}>
            {t.message}
          </div>
        ))}
      </div>
    </div>
  );
}

export default App;
