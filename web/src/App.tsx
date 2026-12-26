import {
  ageBucket,
  classifyErrorKind,
  countBucket,
  getViewportBucket,
  queryLenBucket,
  smallCountBucket,
  trackEvent,
  trackException,
  type BusinessContextSnapshot,
  type EditorMode,
  type ViewportBucket,
} from "@/analytics";
import { useProjects } from "@/home/projects";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  BarChart3,
  BookOpen,
  BookOpenCheck,
  CheckSquare,
  Code2,
  Edit3,
  FilePlus,
  FileText,
  Filter,
  FolderOpen,
  FolderTree,
  GraduationCap,
  Layers,
  Link2,
  Maximize2,
  Minimize2,
  Moon,
  PanelLeft,
  PanelRight,
  Search,
  Sun,
  X,
} from "lucide-react";
import {
  getBackend,
  isWebFsSupported,
  MemoryBackendAdapter,
  type WorkbenchBackend,
} from "@/contracts/ipc";
import type {
  BacklinkEntry,
  FolderEntry,
  NoteDocument,
  NoteRecord,
  OpenTargetMode,
  SearchHit,
  VaultStats,
} from "@/contracts/types";
import { watchSystemTheme, type ThemeMode } from "@/design-system";
import {
  DEMO_HOME_SNAPSHOT,
  DEMO_VAULT_FILES,
  EnglishView,
  flattenLiveDecks,
  HomeView,
  type HomeDemoSnapshot,
  type ManualTodoItem,
} from "@/home";
import { FolderBrowser } from "@/shell/folder-browser";
import { loadPanel } from "./loadPanel";

const NoteEditor = loadPanel(() => import("./NoteEditor").then((module) => module.default));
const CardPreviewPane = loadPanel(() =>
  import("@/review/CardPreviewPane").then((module) => module.CardPreviewPane),
);
const FlashcardReviewView = loadPanel(() =>
  import("@/review/FlashcardReviewView").then((module) => module.FlashcardReviewView),
);
const InsightsView = loadPanel(() =>
  import("@/insights/InsightsView").then((module) => module.InsightsView),
);

export interface AppProps {
  backend?: WorkbenchBackend;
  initialNotePath?: string | null;
}

type MainView = "home" | "cards" | "english" | "insights" | "editor";
type LeftTab = "files" | "search" | "filter";
type RightTab = "backlinks" | "cards";

interface OpenTab {
  path: string;
  title: string;
  dirty: boolean;
}

interface ToastEntry {
  id: number;
  message: string;
  tone: "info" | "success" | "error";
}

interface ConflictBanner {
  path: string;
  diskContent: string;
}

const NEW_NOTE_FOLDER = "knowledge";
const NEW_NOTE_TEMPLATE = `---\ntags:\n  - tmp\nhuman_reviewed: false\n---\n\n`;
const TODOS_STORAGE_KEY = "mw_home_manual_todos_v1";

function loadStoredManualTodos(): ManualTodoItem[] {
  try {
    const raw = window.localStorage.getItem(TODOS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is ManualTodoItem =>
        Boolean(item) &&
        typeof item.id === "string" &&
        typeof item.text === "string" &&
        typeof item.done === "boolean",
    );
  } catch {
    return [];
  }
}

function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  return /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent);
}

function isNewNoteShortcut(e: KeyboardEvent): boolean {
  if (e.altKey || e.shiftKey || e.key.toLowerCase() !== "n") return false;
  return isMacPlatform() ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
}

function pickUniqueNoteTitle(existingNotes: readonly NoteRecord[]): string {
  const taken = new Set(
    existingNotes
      .filter((n) => n.folder.toLowerCase() === NEW_NOTE_FOLDER)
      .map((n) => n.title.toLowerCase()),
  );
  if (!taken.has("未命名")) return "未命名";
  let i = 1;
  while (taken.has(`未命名 ${i}`)) i++;
  return `未命名 ${i}`;
}

function titleFromPath(path: string): string {
  const seg = path.split("/").pop() ?? path;
  return seg.replace(/\.md$/i, "");
}

function normalizeLinkTarget(raw: string): string {
  return raw.trim().replace(/^\/+/, "").replace(/\.md$/i, "").toLowerCase();
}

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
  const [vaultStats, setVaultStats] = useState<VaultStats | null>(null);
  const [vaultError, setVaultError] = useState<string | null>(null);
  const [showVaultInput, setShowVaultInput] = useState(false);
  const [vaultPathDraft, setVaultPathDraft] = useState("");

  const [notes, setNotes] = useState<NoteRecord[]>([]);
  const [allProperties, setAllProperties] = useState<string[]>([]);
  const [folderPath, setFolderPath] = useState("");

  const [tabs, setTabs] = useState<OpenTab[]>([]);
  const [activePath, setActivePath] = useState<string | null>(null);
  const [activeDoc, setActiveDoc] = useState<NoteDocument | null>(null);
  const [editorMode, setEditorMode] = useState<EditorMode>("live");
  const [draftContent, setDraftContent] = useState("");
  const [conflict, setConflict] = useState<ConflictBanner | null>(null);

  const [leftOpen, setLeftOpen] = useState<boolean>(() => Boolean(injectedBackend));
  const [leftTab, setLeftTab] = useState<LeftTab>("files");
  const [rightOpen, setRightOpen] = useState<boolean>(() => Boolean(injectedBackend));
  const [rightTab, setRightTab] = useState<RightTab>("backlinks");
  const [backlinks, setBacklinks] = useState<BacklinkEntry[]>([]);
  const [mainView, setMainView] = useState<MainView>(() =>
    initialNotePath || injectedBackend ? "editor" : "home",
  );
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [reviewDeckPath, setReviewDeckPath] = useState<string | null>(null);
  const [liveSnapshot, setLiveSnapshot] = useState<HomeDemoSnapshot | null>(null);
  const projects = useProjects();
  const [vaultGeneration, setVaultGeneration] = useState(0);
  const [englishChecked, setEnglishChecked] = useState(false);
  const [checkedDeckPaths, setCheckedDeckPaths] = useState<string[]>([]);
  const [manualTodos, setManualTodos] = useState<ManualTodoItem[]>(() =>
    injectedBackend ? [] : loadStoredManualTodos(),
  );

  const [searchText, setSearchText] = useState("");
  const [searchHits, setSearchHits] = useState<SearchHit[]>([]);
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [selectedProp, setSelectedProp] = useState<string | null>(null);

  const [quickOpenVisible, setQuickOpenVisible] = useState(false);
  const [quickQuery, setQuickQuery] = useState("");
  const [quickHits, setQuickHits] = useState<SearchHit[]>([]);
  const [quickIndex, setQuickIndex] = useState(0);

  const [toasts, setToasts] = useState<ToastEntry[]>([]);
  const toastSeq = useRef(1);
  const activePathRef = useRef<string | null>(null);
  const activeDocRef = useRef<NoteDocument | null>(null);
  const dirtyPathsRef = useRef<Set<string>>(new Set());
  const dirtySinceRef = useRef<Map<string, number>>(new Map());
  const notesRef = useRef<NoteRecord[]>([]);
  const vaultStatsRef = useRef<VaultStats | null>(null);
  const mainViewRef = useRef<MainView>(mainView);
  const prevViewRef = useRef<MainView>(mainView);
  const viewEnteredAtRef = useRef<number>(performance.now());
  const viewportBucketRef = useRef<ViewportBucket>(getViewportBucket());
  const drawerOpenedAtRef = useRef<number | null>(null);
  const editorModeRef = useRef<EditorMode>(editorMode);
  const leftOpenRef = useRef(leftOpen);
  const leftTabRef = useRef<LeftTab>(leftTab);
  const manualTodosRef = useRef<ManualTodoItem[]>(manualTodos);
  const checkedDeckPathsRef = useRef<string[]>(checkedDeckPaths);
  const quickOpenSessionRef = useRef<{ openedAt: number } | null>(null);
  const quickQueryRef = useRef(quickQuery);
  const quickHitsRef = useRef<SearchHit[]>(quickHits);
  const sidebarSearchSessionRef = useRef<{ startedAt: number; interacted: boolean } | null>(null);
  const searchTextRef = useRef(searchText);
  const searchHitsRef = useRef<SearchHit[]>(searchHits);
  const appOpenedRef = useRef(false);

  const effectiveHomeSnapshot = useMemo(
    () => liveSnapshot ?? (isDemoMode ? DEMO_HOME_SNAPSHOT : { totalDue: 0, decks: [] }),
    [isDemoMode, liveSnapshot],
  );

  const buildBusinessContextSnapshot = useCallback((): BusinessContextSnapshot => {
    const english = projects.states.english;
    const englishStatus = english?.availability.status ?? "loading";
    const englishPending = english?.today?.data?.pending ?? 0;
    const englishOverdue = english?.today?.data?.overdue ?? 0;
    const checkedSet = new Set(checkedDeckPaths);
    const cardsDue =
      effectiveHomeSnapshot.decks.length > 0
        ? effectiveHomeSnapshot.decks.reduce(
            (sum, deck) => sum + (checkedSet.has(deck.deckPath) ? 0 : deck.dueCount),
            0,
          )
        : effectiveHomeSnapshot.totalDue;
    const todosDoneCount = manualTodos.filter((t) => t.done).length;
    const todosOpenCount = manualTodos.length - todosDoneCount;
    return {
      is_demo_mode: isDemoMode,
      english_status: englishStatus,
      english_pending_bucket: smallCountBucket(englishPending),
      english_overdue_bucket: smallCountBucket(englishOverdue),
      cards_due_bucket: smallCountBucket(cardsDue),
      todos_open_count: todosOpenCount,
      todos_done_count: todosDoneCount,
    };
  }, [checkedDeckPaths, effectiveHomeSnapshot, isDemoMode, manualTodos, projects.states.english]);

  const businessContextRef = useRef<BusinessContextSnapshot>(buildBusinessContextSnapshot());

  activePathRef.current = activePath;
  activeDocRef.current = activeDoc;
  notesRef.current = notes;
  vaultStatsRef.current = vaultStats;
  mainViewRef.current = mainView;
  editorModeRef.current = editorMode;
  leftOpenRef.current = leftOpen;
  leftTabRef.current = leftTab;
  manualTodosRef.current = manualTodos;
  checkedDeckPathsRef.current = checkedDeckPaths;
  quickQueryRef.current = quickQuery;
  quickHitsRef.current = quickHits;
  searchTextRef.current = searchText;
  searchHitsRef.current = searchHits;
  businessContextRef.current = buildBusinessContextSnapshot();

  const markDrawerOpened = useCallback(() => {
    if (drawerOpenedAtRef.current === null) {
      drawerOpenedAtRef.current = performance.now();
    }
  }, []);

  const consumeDrawerDwellMs = useCallback((): number | undefined => {
    if (drawerOpenedAtRef.current === null) return undefined;
    const dwellMs = Math.max(0, Math.round(performance.now() - drawerOpenedAtRef.current));
    drawerOpenedAtRef.current = null;
    return dwellMs;
  }, []);

  const changeEditorMode = useCallback((next: EditorMode, surface: "drawer" | "fullscreen") => {
    const prev = editorModeRef.current;
    if (prev === next) return;
    editorModeRef.current = next;
    setEditorMode(next);
    trackEvent("editor_mode_changed", { from: prev, to: next, surface });
  }, []);

  const openQuickOpen = useCallback(() => {
    quickOpenSessionRef.current = { openedAt: performance.now() };
    quickQueryRef.current = "";
    setQuickQuery("");
    setQuickOpenVisible(true);
  }, []);

  const closeQuickOpen = useCallback((outcome: "opened" | "dismissed") => {
    const session = quickOpenSessionRef.current;
    quickOpenSessionRef.current = null;
    setQuickOpenVisible(false);
    if (!session) return;
    trackEvent("search_ended", {
      surface: "quick_open",
      query_len_bucket: queryLenBucket(quickQueryRef.current.trim().length),
      result_count_bucket: smallCountBucket(quickHitsRef.current.length),
      outcome,
      duration_ms: Math.max(0, Math.round(performance.now() - session.openedAt)),
    });
  }, []);

  const flushSidebarSearch = useCallback((outcome: "opened" | "dismissed") => {
    const session = sidebarSearchSessionRef.current;
    if (!session) return;
    sidebarSearchSessionRef.current = null;
    const trimmedLen = searchTextRef.current.trim().length;
    if (!session.interacted && trimmedLen === 0 && outcome === "dismissed") return;
    trackEvent("search_ended", {
      surface: "sidebar",
      query_len_bucket: queryLenBucket(trimmedLen),
      result_count_bucket: smallCountBucket(searchHitsRef.current.length),
      outcome,
      duration_ms: Math.max(0, Math.round(performance.now() - session.startedAt)),
    });
  }, []);

  const handleSelectLeftTab = useCallback(
    (nextTab: LeftTab) => {
      if (leftTab === nextTab) return;
      if (leftTab === "search") {
        flushSidebarSearch("dismissed");
      }
      if (nextTab === "search") {
        sidebarSearchSessionRef.current = { startedAt: performance.now(), interacted: false };
      }
      setLeftTab(nextTab);
      trackEvent("sidebar_tab_changed", { side: "left", tab: nextTab, open: true });
    },
    [flushSidebarSearch, leftTab],
  );

  const handleSelectRightTab = useCallback(
    (nextTab: RightTab) => {
      if (rightTab === nextTab) return;
      setRightTab(nextTab);
      trackEvent("sidebar_tab_changed", { side: "right", tab: nextTab, open: true });
    },
    [rightTab],
  );

  const trackEnglishOpened = useCallback(
    (source: "rail" | "insights" | "home_card" | "home_skill") => {
      const english = projects.states.english;
      const pending = english?.today?.data?.pending;
      trackEvent("project_opened", {
        project_id: "english",
        source,
        status_at_click: english?.availability.status ?? "loading",
        ...(pending !== undefined ? { english_pending_bucket: smallCountBucket(pending) } : {}),
      });
    },
    [projects.states.english],
  );

  useEffect(() => {
    if (appOpenedRef.current) return;
    appOpenedRef.current = true;
    trackEvent("app_opened", {
      ...businessContextRef.current,
      theme,
      viewport_bucket: getViewportBucket(),
    });
  }, [theme]);

  useEffect(() => {
    if (prevViewRef.current === mainView) return;
    const now = performance.now();
    const dwellMs = Math.max(0, Math.round(now - viewEnteredAtRef.current));
    if (prevViewRef.current === "editor") {
      flushSidebarSearch("dismissed");
    }
    if (mainView === "editor" && leftOpenRef.current && leftTabRef.current === "search") {
      sidebarSearchSessionRef.current = { startedAt: performance.now(), interacted: false };
    }
    trackEvent("view_changed", {
      ...businessContextRef.current,
      from: prevViewRef.current,
      to: mainView,
      dwell_ms: dwellMs,
      viewport_bucket: getViewportBucket(),
    });
    prevViewRef.current = mainView;
    viewEnteredAtRef.current = now;
  }, [flushSidebarSearch, mainView]);

  useEffect(() => {
    let timer: number | undefined;
    const handleResize = () => {
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = undefined;
        const next = getViewportBucket();
        if (next !== viewportBucketRef.current) {
          trackEvent("viewport_changed", { from: viewportBucketRef.current, to: next });
          viewportBucketRef.current = next;
        }
      }, 300);
    };
    window.addEventListener("resize", handleResize);
    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
      window.removeEventListener("resize", handleResize);
    };
  }, []);

  const notify = useCallback((message: string, tone: ToastEntry["tone"] = "info") => {
    const id = toastSeq.current++;
    setToasts((prev) => [...prev.slice(-3), { id, message, tone }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3000);
  }, []);

  // Sync theme attribute/classes on root element
  useEffect(() => {
    return watchSystemTheme(theme);
  }, [theme]);

  // Persist manual todos cleanly in interactive sessions
  useEffect(() => {
    if (injectedBackend) return;
    try {
      window.localStorage.setItem(TODOS_STORAGE_KEY, JSON.stringify(manualTodos));
    } catch {
      // ignore storage quota / private mode failures
    }
  }, [injectedBackend, manualTodos]);

  const refreshDeckSnapshot = useCallback(async () => {
    try {
      const decks = await backend.listReviewDecks();
      const flat = flattenLiveDecks(decks);
      setLiveSnapshot({
        totalDue: flat.reduce((s, d) => s + d.dueCount, 0),
        decks: flat,
      });
    } catch {
      setLiveSnapshot(null);
    }
  }, [backend]);

  useEffect(() => {
    return backend.onReviewStateChange(() => {
      void refreshDeckSnapshot();
    });
  }, [backend, refreshDeckSnapshot]);

  const handleAddManualTodo = useCallback((text: string) => {
    const openAfter = manualTodosRef.current.filter((t) => !t.done).length + 1;
    setManualTodos((prev) => [
      {
        id: `todo-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        text,
        done: false,
        createdAt: Date.now(),
      },
      ...prev,
    ]);
    trackEvent("todo_action", {
      action: "add",
      source: "manual",
      open_count_after: openAfter,
    });
  }, []);

  const handleToggleManualTodo = useCallback((id: string) => {
    const target = manualTodosRef.current.find((t) => t.id === id);
    if (target) {
      const done = !target.done;
      const openBefore = manualTodosRef.current.filter((t) => !t.done).length;
      const openAfter = done ? Math.max(0, openBefore - 1) : openBefore + 1;
      trackEvent("todo_action", {
        action: "toggle",
        source: "manual",
        done,
        ...(typeof target.createdAt === "number"
          ? { age_bucket: ageBucket(target.createdAt) }
          : {}),
        open_count_after: openAfter,
      });
    }
    setManualTodos((prev) => prev.map((t) => (t.id === id ? { ...t, done: !t.done } : t)));
  }, []);

  const handleDeleteManualTodo = useCallback((id: string) => {
    const target = manualTodosRef.current.find((t) => t.id === id);
    const openBefore = manualTodosRef.current.filter((t) => !t.done).length;
    const openAfter = target && !target.done ? Math.max(0, openBefore - 1) : openBefore;
    setManualTodos((prev) => prev.filter((t) => t.id !== id));
    trackEvent("todo_action", {
      action: "delete",
      source: "manual",
      ...(target && typeof target.createdAt === "number"
        ? { age_bucket: ageBucket(target.createdAt) }
        : {}),
      open_count_after: openAfter,
    });
  }, []);

  const handleToggleDeckChecked = useCallback((deckPath: string) => {
    const checked = checkedDeckPathsRef.current.includes(deckPath);
    trackEvent("todo_action", { action: "toggle", source: "deck", done: !checked });
    setCheckedDeckPaths((prev) =>
      prev.includes(deckPath) ? prev.filter((p) => p !== deckPath) : [...prev, deckPath],
    );
  }, []);

  const refreshMetadata = useCallback(async () => {
    try {
      const [stats, noteList, propsList] = await Promise.all([
        backend.getVaultStats(),
        backend.listNotes(),
        backend.getAllProperties(),
      ]);
      setVaultStats(stats);
      setNotes(noteList);
      setAllProperties(propsList);
      setVaultError(null);
      await refreshDeckSnapshot();
    } catch (err) {
      setVaultError(err instanceof Error ? err.message : String(err));
    }
  }, [backend, refreshDeckSnapshot]);

  const loadBacklinks = useCallback(
    async (path: string | null) => {
      if (!path) {
        setBacklinks([]);
        return;
      }
      try {
        const list = await backend.getBacklinks(path);
        setBacklinks(list);
      } catch {
        setBacklinks([]);
      }
    },
    [backend],
  );

  const openNote = useCallback(
    async (
      path: string,
      _mode?: OpenTargetMode,
      presentation: "auto" | "drawer" | "fullscreen" = "auto",
    ) => {
      try {
        const doc = await backend.readNote(path);
        setTabs((prev) => {
          if (prev.some((t) => t.path === doc.path)) return prev;
          return [...prev, { path: doc.path, title: doc.meta.title, dirty: false }];
        });
        setActivePath(doc.path);
        setActiveDoc(doc);
        setDraftContent(doc.content);
        setConflict(null);
        dirtyPathsRef.current.delete(doc.path);
        dirtySinceRef.current.delete(doc.path);
        void loadBacklinks(doc.path);

        if (
          presentation === "fullscreen" ||
          (presentation === "auto" && mainViewRef.current === "editor")
        ) {
          drawerOpenedAtRef.current = null;
          setMainView("editor");
          setDrawerOpen(false);
        } else {
          markDrawerOpened();
          setDrawerOpen(true);
        }
      } catch (err) {
        trackEvent("note_action", {
          action: "open_failed",
          error_kind: classifyErrorKind(err),
        });
        trackException(err, { area: "note_open" });
        notify(`打开失败：${err instanceof Error ? err.message : String(err)}`, "error");
      }
    },
    [backend, loadBacklinks, markDrawerOpened, notify],
  );

  const saveContent = useCallback(
    async (content: string, path: string) => {
      try {
        const updated = await backend.writeNote(path, content);
        const dirtySince = dirtySinceRef.current.get(path);
        dirtyPathsRef.current.delete(path);
        dirtySinceRef.current.delete(path);
        trackEvent("note_action", {
          action: "save",
          dirty_ms:
            dirtySince !== undefined ? Math.max(0, Math.round(performance.now() - dirtySince)) : 0,
        });
        setTabs((prev) =>
          prev.map((t) =>
            t.path === path ? { ...t, title: updated.meta.title, dirty: false } : t,
          ),
        );
        if (activePathRef.current === path) {
          setActiveDoc((prev) => (prev && prev.path === path ? { ...updated } : prev));
        }
        setConflict((prev) => (prev?.path === path ? null : prev));
        void refreshMetadata();
      } catch (err) {
        trackEvent("note_action", {
          action: "save_failed",
          error_kind: classifyErrorKind(err),
        });
        trackException(err, { area: "note_save" });
        notify(`保存失败：${err instanceof Error ? err.message : String(err)}`, "error");
      }
    },
    [backend, notify, refreshMetadata],
  );

  const handleContentChange = useCallback((nextContent: string, path: string) => {
    if (!dirtySinceRef.current.has(path)) {
      dirtySinceRef.current.set(path, performance.now());
    }
    dirtyPathsRef.current.add(path);
    setDraftContent(nextContent);
    setTabs((prev) => prev.map((t) => (t.path === path && !t.dirty ? { ...t, dirty: true } : t)));
  }, []);

  const closeTab = useCallback(
    (path: string) => {
      setTabs((prev) => {
        const idx = prev.findIndex((t) => t.path === path);
        if (idx < 0) return prev;
        const nextTabs = prev.filter((t) => t.path !== path);
        if (activePathRef.current === path) {
          const fallback = nextTabs[Math.min(idx, nextTabs.length - 1)];
          if (fallback) {
            void openNote(fallback.path);
          } else {
            setActivePath(null);
            setActiveDoc(null);
            setDraftContent("");
            setBacklinks([]);
          }
        }
        return nextTabs;
      });
      dirtyPathsRef.current.delete(path);
      dirtySinceRef.current.delete(path);
    },
    [openNote],
  );

  const handleOpenVault = useCallback(
    async (explicitPath?: string) => {
      const startedAt = performance.now();
      try {
        const stats = await realBackend.openVault(explicitPath);
        setIsDemoMode(false);
        setCheckedDeckPaths([]);
        setLiveSnapshot(null);
        setNotes([]);
        setVaultGeneration((n) => n + 1);
        setVaultStats(stats);
        setVaultError(null);
        setShowVaultInput(false);
        setMainView("home");
        drawerOpenedAtRef.current = null;
        setDrawerOpen(false);
        setTabs([]);
        setActivePath(null);
        setActiveDoc(null);
        setDraftContent("");
        setFolderPath("");
        dirtyPathsRef.current.clear();
        dirtySinceRef.current.clear();
        trackEvent("vault_opened", {
          ok: true,
          duration_ms: Math.round(performance.now() - startedAt),
          file_count_bucket: countBucket(stats.markdownFiles),
        });
        notify(`已打开目录：${stats.vaultRoot}（${stats.markdownFiles} 篇笔记）`, "success");
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.toLowerCase().includes("abort")) return;
        trackEvent("vault_opened", {
          ok: false,
          duration_ms: Math.round(performance.now() - startedAt),
          error_kind: classifyErrorKind(err),
        });
        trackException(err, { area: "vault_open" });
        setVaultError(msg);
        notify(`打开目录失败：${msg}`, "error");
      }
    },
    [notify, realBackend],
  );

  function chooseVault() {
    if (realBackend.kind === "web-fs") {
      void handleOpenVault();
    } else {
      setVaultPathDraft(isDemoMode ? "" : (vaultStats?.vaultRoot ?? ""));
      setShowVaultInput(true);
    }
  }

  const handleCreateNote = useCallback(async () => {
    if (!vaultStatsRef.current) {
      notify("请先打开一个本地目录后再新建笔记", "info");
      return;
    }
    const title = pickUniqueNoteTitle(notesRef.current);
    try {
      const doc = await backend.createNote(NEW_NOTE_FOLDER, title, NEW_NOTE_TEMPLATE);
      notesRef.current = [...notesRef.current, doc.meta];
      setNotes((prev) => [...prev, doc.meta]);
      setEditorMode((cur) => (cur === "reading" ? "live" : cur));
      await openNote(doc.path);
      void refreshMetadata();
      trackEvent("note_action", { action: "create" });
      notify(`已新建：${doc.path}（#tmp）`, "success");
    } catch (err) {
      notify(`创建失败：${err instanceof Error ? err.message : String(err)}`, "error");
    }
  }, [backend, notify, openNote, refreshMetadata]);

  const handleRenameEntry = useCallback(
    async (entry: FolderEntry) => {
      const nextName = window.prompt("重命名为（纯文件重命名，不自动改写双链）", entry.name);
      if (!nextName?.trim() || nextName.trim() === entry.name) return;
      const parent = entry.path.includes("/")
        ? entry.path.slice(0, entry.path.lastIndexOf("/"))
        : "";
      const newPath = parent ? `${parent}/${nextName.trim()}` : nextName.trim();
      try {
        const renamed = await backend.renamePath(entry.path, newPath);
        setTabs((prev) =>
          prev.map((t) =>
            t.path === entry.path ? { ...t, path: renamed, title: titleFromPath(renamed) } : t,
          ),
        );
        if (activePathRef.current === entry.path) {
          await openNote(renamed);
        }
        await refreshMetadata();
        notify(`已重命名为：${renamed}`, "success");
      } catch (err) {
        trackEvent("note_action", {
          action: "rename_failed",
          error_kind: classifyErrorKind(err),
        });
        trackException(err, { area: "note_rename" });
        notify(`重命名失败：${err instanceof Error ? err.message : String(err)}`, "error");
      }
    },
    [backend, notify, openNote, refreshMetadata],
  );

  const handleOpenWikiLink = useCallback(
    async (rawTarget: string, _fromPath?: string) => {
      const targetPart = rawTarget.split("|")[0]?.split("#")[0] ?? rawTarget;
      const norm = normalizeLinkTarget(targetPart);
      if (!norm) return;
      const match = notes.find((n) => {
        const noExt = n.path.replace(/\.md$/i, "").toLowerCase();
        const stem = n.title.toLowerCase();
        return noExt === norm || stem === norm;
      });
      if (match) {
        await openNote(match.path);
        return;
      }
      trackEvent("note_action", { action: "wikilink_missing" });
      const create = window.confirm(`未找到笔记「${targetPart}」，是否立即创建？`);
      if (create) {
        const folder = activePathRef.current?.includes("/")
          ? activePathRef.current.slice(0, activePathRef.current.lastIndexOf("/"))
          : folderPath;
        try {
          const created = await backend.createNote(folder, targetPart.trim(), "");
          await refreshMetadata();
          await openNote(created.path);
        } catch (err) {
          notify(`创建失败：${err instanceof Error ? err.message : String(err)}`, "error");
        }
      }
    },
    [backend, folderPath, notes, notify, openNote, refreshMetadata],
  );

  const resolveAssetUrl = useCallback(
    async (vaultRelPath: string, fromNotePath?: string) => {
      const resolved = await backend.resolveAssetUrl(vaultRelPath, fromNotePath);
      return resolved ?? vaultRelPath;
    },
    [backend],
  );

  // Initial vault load
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (isDemoMode || vaultGeneration) {
        await refreshMetadata();
        return;
      }
      if (backend.kind === "web-fs") return;
      try {
        await refreshMetadata();
      } catch {
        const def = await backend.getDefaultVaultPath();
        if (def && !cancelled) {
          await handleOpenVault(def);
        }
      }
      if (!cancelled && initialNotePath) {
        await openNote(initialNotePath);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    backend,
    handleOpenVault,
    initialNotePath,
    isDemoMode,
    vaultGeneration,
    openNote,
    refreshMetadata,
  ]);

  // External file change auto hot-reload (silent when clean, conflict banner when dirty)
  useEffect(() => {
    return backend.onVaultChange((ev) => {
      if (ev.internal) return;
      void refreshMetadata();
      const cur = activePathRef.current;
      if (cur && ev.path === cur && ev.kind === "modified") {
        void (async () => {
          try {
            const diskDoc = await backend.readNote(cur);
            if (dirtyPathsRef.current.has(cur)) {
              setConflict({ path: cur, diskContent: diskDoc.content });
              trackEvent("note_action", { action: "conflict_detected" });
            } else {
              setActiveDoc(diskDoc);
              setDraftContent(diskDoc.content);
              setConflict(null);
              void loadBacklinks(cur);
              notify("检测到外部修改，已自动热重载", "info");
            }
          } catch {
            // ignore transient partial write errors
          }
        })();
      }
      if (cur && ev.path === cur && ev.kind === "deleted") {
        notify("当前笔记已在外部被删除或移动", "error");
      }
    });
  }, [backend, loadBacklinks, notify, refreshMetadata]);

  // Debounced full-text search
  useEffect(() => {
    if (leftTab !== "search") return;
    if (!vaultStats) {
      setSearchHits([]);
      return;
    }
    const timer = window.setTimeout(() => {
      void backend
        .searchVault({
          text: searchText,
          limit: 80,
          sortBy: searchText.trim() ? "relevance" : "mtime",
        })
        .then((hits) => {
          searchHitsRef.current = hits;
          setSearchHits(hits);
          if (hits.length > 0 && sidebarSearchSessionRef.current) {
            sidebarSearchSessionRef.current.interacted = true;
          }
        })
        .catch(() => setSearchHits([]));
    }, 80);
    return () => window.clearTimeout(timer);
  }, [backend, leftTab, searchText, vaultStats]);

  // Quick Open search
  useEffect(() => {
    if (!quickOpenVisible || !vaultStats) return;
    const timer = window.setTimeout(() => {
      void backend
        .searchVault({
          text: quickQuery,
          limit: 30,
          sortBy: quickQuery.trim() ? "relevance" : "mtime",
        })
        .then((hits) => {
          quickHitsRef.current = hits;
          setQuickHits(hits);
          setQuickIndex(0);
        })
        .catch(() => setQuickHits([]));
    }, 60);
    return () => window.clearTimeout(timer);
  }, [backend, quickOpenVisible, quickQuery, vaultStats]);

  // Global keyboard shortcuts (Cmd+N New note, Cmd/Ctrl+P Quick Open, Cmd/Ctrl+S Save)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isNewNoteShortcut(e)) {
        e.preventDefault();
        void handleCreateNote();
        return;
      }
      const mod = e.metaKey || e.ctrlKey;
      if (mod && (e.key.toLowerCase() === "p" || e.key.toLowerCase() === "k")) {
        e.preventDefault();
        if (quickOpenVisible) {
          closeQuickOpen("dismissed");
        } else {
          openQuickOpen();
        }
        return;
      }
      if (mod && e.key.toLowerCase() === "s") {
        if (activePathRef.current) {
          e.preventDefault();
          void saveContent(draftContent, activePathRef.current);
        }
        return;
      }
      if (e.key === "Escape") {
        if (quickOpenVisible) {
          e.preventDefault();
          closeQuickOpen("dismissed");
          return;
        }
        if (showVaultInput) {
          e.preventDefault();
          setShowVaultInput(false);
          return;
        }
        if (drawerOpen && mainViewRef.current !== "editor") {
          e.preventDefault();
          const dwellMs = consumeDrawerDwellMs();
          setDrawerOpen(false);
          trackEvent("note_drawer_toggled", {
            open: false,
            fullscreen: false,
            has_note: Boolean(activeDocRef.current),
            ...(dwellMs !== undefined ? { dwell_ms: dwellMs } : {}),
          });
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    closeQuickOpen,
    consumeDrawerDwellMs,
    draftContent,
    drawerOpen,
    handleCreateNote,
    openQuickOpen,
    quickOpenVisible,
    saveContent,
    showVaultInput,
  ]);

  // Tag & YAML property aggregation
  const tagCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const n of notes) {
      for (const t of n.tags) {
        map.set(t, (map.get(t) ?? 0) + 1);
      }
    }
    return [...map.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "zh-CN"));
  }, [notes]);

  const filteredNotes = useMemo(() => {
    return notes
      .filter((n) => {
        if (selectedTag && !n.tags.includes(selectedTag)) return false;
        if (selectedProp && !(selectedProp in n.properties)) return false;
        return true;
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
  }, [notes, selectedProp, selectedTag]);

  const hasActiveFilter = Boolean(selectedTag || selectedProp);
  const isEditorView = mainView === "editor";
  const hasDirtyNotes = tabs.some((t) => t.dirty);

  const handleToggleNoteDrawer = useCallback(() => {
    if (mainView === "editor") {
      drawerOpenedAtRef.current = performance.now();
      setMainView("home");
      setDrawerOpen(true);
      trackEvent("note_drawer_toggled", {
        open: true,
        fullscreen: false,
        has_note: Boolean(activeDoc),
      });
      return;
    }
    if (drawerOpen) {
      const dwellMs = consumeDrawerDwellMs();
      setDrawerOpen(false);
      trackEvent("note_drawer_toggled", {
        open: false,
        fullscreen: false,
        has_note: Boolean(activeDoc),
        ...(dwellMs !== undefined ? { dwell_ms: dwellMs } : {}),
      });
      return;
    }
    drawerOpenedAtRef.current = performance.now();
    if (activeDoc) {
      setDrawerOpen(true);
      trackEvent("note_drawer_toggled", { open: true, fullscreen: false, has_note: true });
    } else if (notes.length > 0) {
      const preferred = notes.find((n) => n.folder === "knowledge") ?? notes[0];
      void openNote(preferred.path, undefined, "drawer");
      trackEvent("note_drawer_toggled", { open: true, fullscreen: false, has_note: true });
    } else {
      setDrawerOpen(true);
      trackEvent("note_drawer_toggled", { open: true, fullscreen: false, has_note: false });
    }
  }, [activeDoc, consumeDrawerDwellMs, drawerOpen, mainView, notes, openNote]);

  function renderEditor(doc: NoteDocument, surface: "fullscreen" | "drawer") {
    return editorMode === "source" ? (
      <textarea
        className="mw-source-editor"
        data-testid="source-editor"
        spellCheck={false}
        value={draftContent}
        onChange={(e) => handleContentChange(e.target.value, doc.path)}
      />
    ) : (
      <NoteEditor
        key={doc.path}
        document={doc}
        mode={editorMode}
        allProperties={allProperties}
        onChange={handleContentChange}
        onSave={saveContent}
        onModeChange={(next) => changeEditorMode(next, surface)}
        onOpenLink={(target, from) => void handleOpenWikiLink(target, from ?? undefined)}
        resolveAssetUrl={resolveAssetUrl}
        showRail={surface === "fullscreen"}
      />
    );
  }

  return (
    <div className="mw-app" data-testid="editor-app">
      {/* Left Minimal Activity Rail: Primary flow on top, quiet MD utility tools on bottom */}
      <nav className="mw-rail" aria-label="主导航">
        <div className="mw-rail-group">
          <button
            type="button"
            className={`mw-rail-btn ${mainView === "home" ? "is-active" : ""}`}
            onClick={() => {
              if (mainView !== "home") void projects.refresh(false, "view_switch");
              setMainView("home");
            }}
            title="首页 · 今日待办"
            aria-label="首页"
            aria-current={mainView === "home" ? "page" : undefined}
          >
            <CheckSquare size={18} />
          </button>
          {vaultStats && (
            <button
              type="button"
              className={`mw-rail-btn ${mainView === "cards" ? "is-active" : ""}`}
              onClick={() => setMainView("cards")}
              title="知识卡片复习"
              aria-label="卡片"
              aria-current={mainView === "cards" ? "page" : undefined}
            >
              <GraduationCap size={18} />
            </button>
          )}
          <button
            type="button"
            className={`mw-rail-btn ${mainView === "english" ? "is-active" : ""}`}
            onClick={() => {
              if (mainView !== "english") {
                trackEnglishOpened("rail");
                void projects.refresh(false, "view_switch");
              }
              setMainView("english");
            }}
            title="英语单词 · 词汇内化"
            aria-label="英语"
            aria-current={mainView === "english" ? "page" : undefined}
          >
            <BookOpenCheck size={18} />
          </button>
          <button
            type="button"
            className={`mw-rail-btn ${mainView === "insights" ? "is-active" : ""}`}
            onClick={() => setMainView("insights")}
            title="学习概览"
            aria-label="学习概览"
            aria-current={mainView === "insights" ? "page" : undefined}
            data-testid="nav-insights"
          >
            <BarChart3 size={18} />
          </button>
        </div>

        <div className="mw-rail-group mw-rail-bottom">
          <button
            type="button"
            className="mw-rail-btn"
            onClick={openQuickOpen}
            title="快速搜索笔记（⌘P）"
            aria-label="快速搜索笔记"
          >
            <Search size={17} />
          </button>
          <button
            type="button"
            className={`mw-rail-btn ${isEditorView || drawerOpen ? "is-active" : ""} ${!isEditorView && drawerOpen ? "is-drawer-active" : ""}`}
            onClick={handleToggleNoteDrawer}
            title="Markdown 笔记抽屉（新建 ⌘N）"
            aria-label="Markdown 编辑器"
            aria-pressed={isEditorView || drawerOpen}
            data-testid="open-md-editor-icon"
          >
            <FileText size={17} />
            {hasDirtyNotes && <span className="mw-rail-dot" aria-hidden="true" />}
          </button>
          <button
            type="button"
            className="mw-rail-btn"
            onClick={() => {
              const next = theme === "dark" ? "light" : "dark";
              setTheme(next);
              trackEvent("theme_toggled", { theme: next });
            }}
            title="切换浅色/深色主题"
            aria-label="切换主题"
          >
            {theme === "dark" ? <Sun size={17} /> : <Moon size={17} />}
          </button>
        </div>
      </nav>

      {/* Main Stage */}
      <div className="mw-stage">
        {/* Fullscreen MD Editor Toolbar (only visible when expanded to full editor mode) */}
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
                title="切换文件/搜索侧栏"
                aria-label="切换侧边栏"
                aria-pressed={leftOpen}
              >
                <PanelLeft size={16} />
              </button>
              <button
                type="button"
                className="mw-topbar-btn"
                onClick={chooseVault}
                title="打开真实本地目录"
              >
                <FolderOpen size={15} />
                <span>
                  {isDemoMode
                    ? "打开目录"
                    : vaultStats
                      ? vaultStats.vaultRoot.split("/").pop() || "已打开"
                      : "打开目录"}
                </span>
              </button>
              {vaultStats && (
                <button
                  type="button"
                  className="mw-icon-btn"
                  onClick={() => void handleCreateNote()}
                  title="新建笔记（⌘N，存入 knowledge/ 并带 #tmp）"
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
              title="快速切换 / 搜索（⌘P）"
            >
              <Search size={13} />
              <span>快速切换笔记…</span>
              <kbd>⌘P</kbd>
            </button>

            <div className="mw-topbar-group">
              {activeDoc && (
                <div className="mw-mode-switch" role="group" aria-label="编辑模式">
                  <button
                    type="button"
                    className={editorMode === "live" ? "is-active" : ""}
                    onClick={() => changeEditorMode("live", "fullscreen")}
                    title="实时预览"
                    aria-pressed={editorMode === "live"}
                  >
                    <Edit3 size={13} />
                    <span>预览</span>
                  </button>
                  <button
                    type="button"
                    className={editorMode === "reading" ? "is-active" : ""}
                    onClick={() => changeEditorMode("reading", "fullscreen")}
                    title="阅读模式"
                    aria-pressed={editorMode === "reading"}
                  >
                    <BookOpen size={13} />
                    <span>阅读</span>
                  </button>
                  <button
                    type="button"
                    className={editorMode === "source" ? "is-active" : ""}
                    onClick={() => changeEditorMode("source", "fullscreen")}
                    title="纯源码模式（无损检查）"
                    aria-pressed={editorMode === "source"}
                  >
                    <Code2 size={13} />
                    <span>源码</span>
                  </button>
                </div>
              )}
              {activeDoc && <span className="mw-topbar-divider" aria-hidden="true" />}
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
                    has_note: Boolean(activeDoc),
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
                title="切换反向链接/卡片预览面板"
                aria-label="切换反向链接面板"
                aria-pressed={rightOpen}
              >
                <PanelRight size={16} />
              </button>
            </div>
          </header>
        )}

        {/* Main Stage Body: docked split on desktop, slide-over overlay on narrow screens */}
        <div className="mw-stage-body">
          <div className="mw-main">
            {/* Left Management Sidebar (only in MD editor view) */}
            {isEditorView && leftOpen && (
              <aside className="mw-sidebar mw-sidebar-left">
                <nav className="mw-sidebar-tabs" aria-label="管理视图">
                  <button
                    type="button"
                    className={leftTab === "files" ? "is-active" : ""}
                    onClick={() => handleSelectLeftTab("files")}
                  >
                    <FolderTree size={14} />
                    <span>文件</span>
                  </button>
                  <button
                    type="button"
                    className={leftTab === "search" ? "is-active" : ""}
                    onClick={() => handleSelectLeftTab("search")}
                  >
                    <Search size={14} />
                    <span>搜索</span>
                  </button>
                  <button
                    type="button"
                    className={leftTab === "filter" ? "is-active" : ""}
                    onClick={() => handleSelectLeftTab("filter")}
                  >
                    <Filter size={14} />
                    <span>筛选</span>
                  </button>
                </nav>

                <div className="mw-sidebar-body">
                  {!vaultStats ? (
                    <div className="mw-empty-side">
                      <p>尚未打开 Markdown 目录</p>
                      {backend.kind === "web-fs" && !isWebFsSupported() && (
                        <p className="mw-muted">
                          当前浏览器不支持 File System Access API，请使用 Chrome / Edge 或桌面版。
                        </p>
                      )}
                    </div>
                  ) : leftTab === "files" ? (
                    <FolderBrowser
                      folderPath={folderPath}
                      activeNotePath={activePath}
                      backend={backend}
                      onNavigate={setFolderPath}
                      onOpenNote={(p, m) => void openNote(p, m)}
                      onRenameRequest={handleRenameEntry}
                      onDeleted={(p) => {
                        closeTab(p);
                        void refreshMetadata();
                      }}
                      onNotify={notify}
                    />
                  ) : leftTab === "search" ? (
                    <div className="mw-search-panel">
                      <input
                        type="search"
                        className="mw-search-input"
                        placeholder="全文搜索标题、正文、标签…"
                        value={searchText}
                        onChange={(e) => {
                          if (!sidebarSearchSessionRef.current) {
                            sidebarSearchSessionRef.current = {
                              startedAt: performance.now(),
                              interacted: true,
                            };
                          } else {
                            sidebarSearchSessionRef.current.interacted = true;
                          }
                          searchTextRef.current = e.target.value;
                          setSearchText(e.target.value);
                        }}
                        autoFocus
                      />
                      <div className="mw-result-list">
                        {searchHits.map((hit) => (
                          <button
                            key={hit.path}
                            type="button"
                            className={`mw-result-item ${hit.path === activePath ? "is-active" : ""}`}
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
                              void openNote(hit.path);
                            }}
                          >
                            <div className="mw-result-title">{hit.title}</div>
                            <div className="mw-result-path">{hit.path}</div>
                            {hit.snippet && <div className="mw-result-snippet">{hit.snippet}</div>}
                          </button>
                        ))}
                        {searchHits.length === 0 && (
                          <p className="mw-muted mw-pad">没有匹配的笔记</p>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="mw-filter-panel">
                      <div className="mw-filter-section">
                        <div className="mw-section-head">
                          <span>标签</span>
                          {selectedTag && (
                            <button
                              type="button"
                              className="mw-link-btn"
                              onClick={() => setSelectedTag(null)}
                            >
                              清除
                            </button>
                          )}
                        </div>
                        <div className="mw-chip-wrap">
                          {tagCounts.slice(0, 60).map(([tag, count]) => (
                            <button
                              key={tag}
                              type="button"
                              className={`mw-chip ${selectedTag === tag ? "is-active" : ""}`}
                              onClick={() => setSelectedTag((cur) => (cur === tag ? null : tag))}
                            >
                              #{tag} <em>{count}</em>
                            </button>
                          ))}
                          {tagCounts.length === 0 && <span className="mw-muted">暂无标签</span>}
                        </div>
                      </div>

                      <div className="mw-filter-section">
                        <div className="mw-section-head">
                          <span>YAML 属性</span>
                          {selectedProp && (
                            <button
                              type="button"
                              className="mw-link-btn"
                              onClick={() => setSelectedProp(null)}
                            >
                              清除
                            </button>
                          )}
                        </div>
                        <div className="mw-chip-wrap">
                          {allProperties.map((prop) => (
                            <button
                              key={prop}
                              type="button"
                              className={`mw-chip ${selectedProp === prop ? "is-active" : ""}`}
                              onClick={() => setSelectedProp((cur) => (cur === prop ? null : prop))}
                            >
                              {prop}
                            </button>
                          ))}
                          {allProperties.length === 0 && <span className="mw-muted">暂无属性</span>}
                        </div>
                      </div>

                      <div className="mw-filter-section">
                        <div className="mw-section-head">
                          <span>
                            {hasActiveFilter
                              ? `匹配笔记（${filteredNotes.length}）`
                              : `全部笔记（${filteredNotes.length}）`}
                          </span>
                        </div>
                        <div className="mw-result-list">
                          {filteredNotes.slice(0, 120).map((note) => (
                            <button
                              key={note.path}
                              type="button"
                              className={`mw-result-item ${note.path === activePath ? "is-active" : ""}`}
                              onClick={() => void openNote(note.path)}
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
              {isEditorView && tabs.length > 0 && (
                <div className="mw-tabbar" role="tablist">
                  {tabs.map((tab) => (
                    <div
                      key={tab.path}
                      role="tab"
                      aria-selected={tab.path === activePath}
                      className={`mw-tab ${tab.path === activePath ? "is-active" : ""}`}
                      onClick={() => void openNote(tab.path)}
                    >
                      <span className="mw-tab-title">
                        {tab.dirty && <span className="mw-dirty-dot" aria-label="未保存" />}
                        {tab.title}
                      </span>
                      <button
                        type="button"
                        className="mw-tab-close"
                        onClick={(e) => {
                          e.stopPropagation();
                          closeTab(tab.path);
                        }}
                        aria-label={`关闭 ${tab.title}`}
                      >
                        <X size={12} />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {conflict && conflict.path === activePath && (
                <div className="mw-conflict-bar" role="alert">
                  <AlertTriangle size={15} />
                  <span>磁盘上的此文件已被外部修改，但你当前有未保存改动。</span>
                  <div className="mw-conflict-actions">
                    <button
                      type="button"
                      onClick={() => {
                        dirtyPathsRef.current.delete(conflict.path);
                        dirtySinceRef.current.delete(conflict.path);
                        setDraftContent(conflict.diskContent);
                        setActiveDoc((prev) =>
                          prev ? { ...prev, content: conflict.diskContent } : prev,
                        );
                        setConflict(null);
                        setTabs((prev) =>
                          prev.map((t) => (t.path === conflict.path ? { ...t, dirty: false } : t)),
                        );
                        trackEvent("note_action", {
                          action: "conflict_resolved",
                          resolution: "disk",
                        });
                      }}
                    >
                      加载磁盘版本
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setConflict(null);
                        trackEvent("note_action", {
                          action: "conflict_resolved",
                          resolution: "local",
                        });
                      }}
                    >
                      保留本地
                    </button>
                  </div>
                </div>
              )}

              <div className="mw-editor-surface">
                {mainView === "english" ? (
                  <EnglishView
                    project={projects.states.english}
                    onBackHome={() => {
                      setMainView("home");
                      void projects.refresh(false, "view_switch");
                    }}
                    onRefreshSummary={() => void projects.refresh(false, "manual")}
                    onTrackRefresh={() => void projects.recordManualRefresh("english")}
                  />
                ) : mainView === "insights" ? (
                  <InsightsView
                    onOpenDeckReview={(deckPath) => {
                      setReviewDeckPath(deckPath ?? null);
                      setMainView("cards");
                    }}
                    onOpenEnglish={() => {
                      trackEnglishOpened("insights");
                      setMainView("english");
                      void projects.refresh(false, "view_switch");
                    }}
                  />
                ) : mainView === "cards" ? (
                  <FlashcardReviewView
                    backend={backend}
                    initialDeckPath={reviewDeckPath}
                    compactMode={drawerOpen}
                    isDemoMode={isDemoMode}
                    onOpenSourceNote={(p) => {
                      // Open card source note right beside the review session in the slide-over drawer!
                      void openNote(p, undefined, "drawer");
                    }}
                    onClose={() => setMainView("home")}
                  />
                ) : mainView === "home" || !activeDoc ? (
                  <HomeView
                    snapshot={effectiveHomeSnapshot}
                    isDemoMode={isDemoMode}
                    manualTodos={manualTodos}
                    checkedDeckPaths={checkedDeckPaths}
                    projects={projects}
                    onChooseVault={chooseVault}
                    englishChecked={englishChecked}
                    onAddManualTodo={handleAddManualTodo}
                    onToggleManualTodo={handleToggleManualTodo}
                    onDeleteManualTodo={handleDeleteManualTodo}
                    onToggleDeckChecked={handleToggleDeckChecked}
                    onStartReview={(deckPath) => {
                      setReviewDeckPath(deckPath ?? null);
                      setMainView("cards");
                    }}
                    onToggleEnglishChecked={() => {
                      const done = !englishChecked;
                      setEnglishChecked(done);
                      trackEvent("todo_action", { action: "toggle", source: "english", done });
                    }}
                    onOpenEnglish={(skillKey) => {
                      trackEnglishOpened(skillKey ? "home_skill" : "home_card");
                      setMainView("english");
                      void projects.refresh(false, "view_switch");
                    }}
                  />
                ) : (
                  renderEditor(activeDoc, "fullscreen")
                )}
              </div>
            </section>

            {/* Right Backlinks & Card Preview Sidebar (only in fullscreen MD editor view) */}
            {isEditorView && rightOpen && (
              <aside className="mw-sidebar mw-sidebar-right">
                <nav className="mw-sidebar-tabs mw-sidebar-tabs-2" aria-label="右侧面板">
                  <button
                    type="button"
                    className={rightTab === "backlinks" ? "is-active" : ""}
                    onClick={() => handleSelectRightTab("backlinks")}
                  >
                    <Link2 size={13} />
                    <span>反链（{backlinks.length}）</span>
                  </button>
                  <button
                    type="button"
                    className={rightTab === "cards" ? "is-active" : ""}
                    onClick={() => handleSelectRightTab("cards")}
                  >
                    <Layers size={13} />
                    <span>卡片预览</span>
                  </button>
                </nav>
                <div className="mw-sidebar-body">
                  {rightTab === "cards" ? (
                    <CardPreviewPane
                      notePath={activePath}
                      noteContent={activeDoc ? draftContent : null}
                      cursorLine={null}
                      backend={backend}
                      onOpenFullReview={(deck) => {
                        setReviewDeckPath(deck ?? null);
                        setMainView("cards");
                      }}
                    />
                  ) : !activeDoc ? (
                    <p className="mw-muted mw-pad">打开一篇笔记以查看引用它的笔记</p>
                  ) : backlinks.length === 0 ? (
                    <p className="mw-muted mw-pad">暂无其他笔记引用当前文档</p>
                  ) : (
                    <div className="mw-result-list">
                      {backlinks.map((bl, idx) => (
                        <button
                          key={`${bl.path}:${bl.line}:${idx}`}
                          type="button"
                          className="mw-result-item"
                          onClick={() => void openNote(bl.path, undefined, "fullscreen")}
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

          {/* Two-Stage Right Slide-Over Markdown Note Drawer (non-disruptive quick capture & reference) */}
          {!isEditorView && drawerOpen && (
            <aside
              className="mw-note-drawer"
              data-testid="note-drawer"
              aria-label="快捷 Markdown 笔记抽屉"
            >
              <header className="mw-drawer-header">
                <div className="mw-drawer-title-group">
                  <FileText size={14} className="mw-drawer-icon" />
                  <span className="mw-drawer-title" title={activeDoc?.path ?? ""}>
                    {activeDoc ? activeDoc.meta.title : "随手记"}
                  </span>
                  {activePath && tabs.find((t) => t.path === activePath)?.dirty && (
                    <span className="mw-dirty-dot" aria-label="未保存" />
                  )}
                </div>

                <div className="mw-drawer-actions">
                  <button
                    type="button"
                    className="mw-icon-btn"
                    onClick={() => void handleCreateNote()}
                    title="新建笔记（⌘N，存入 knowledge/ 并带 #tmp）"
                    aria-label="新建笔记"
                  >
                    <FilePlus size={15} />
                  </button>
                  {activeDoc && (
                    <div
                      className="mw-mode-switch mw-mode-switch-compact"
                      role="group"
                      aria-label="抽屉编辑模式"
                    >
                      <button
                        type="button"
                        className={editorMode === "live" ? "is-active" : ""}
                        onClick={() => changeEditorMode("live", "drawer")}
                        title="实时预览"
                        aria-pressed={editorMode === "live"}
                      >
                        <Edit3 size={12} aria-hidden="true" />
                        <span>预览</span>
                      </button>
                      <button
                        type="button"
                        className={editorMode === "reading" ? "is-active" : ""}
                        onClick={() => changeEditorMode("reading", "drawer")}
                        title="阅读模式"
                        aria-pressed={editorMode === "reading"}
                      >
                        <BookOpen size={12} aria-hidden="true" />
                        <span>阅读</span>
                      </button>
                      <button
                        type="button"
                        className={editorMode === "source" ? "is-active" : ""}
                        onClick={() => changeEditorMode("source", "drawer")}
                        title="纯源码模式"
                        aria-pressed={editorMode === "source"}
                      >
                        <Code2 size={12} aria-hidden="true" />
                        <span>源码</span>
                      </button>
                    </div>
                  )}
                  <span className="mw-drawer-divider" aria-hidden="true" />
                  <button
                    type="button"
                    className="mw-icon-btn"
                    onClick={() => {
                      const dwellMs = consumeDrawerDwellMs();
                      setDrawerOpen(false);
                      setMainView("editor");
                      trackEvent("note_drawer_toggled", {
                        open: true,
                        fullscreen: true,
                        has_note: Boolean(activeDoc || notes.length > 0),
                        ...(dwellMs !== undefined ? { dwell_ms: dwellMs } : {}),
                      });
                      if (!activeDoc && notes.length > 0) {
                        void openNote(notes[0].path, undefined, "fullscreen");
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
                      const dwellMs = consumeDrawerDwellMs();
                      setDrawerOpen(false);
                      trackEvent("note_drawer_toggled", {
                        open: false,
                        fullscreen: false,
                        has_note: Boolean(activeDoc),
                        ...(dwellMs !== undefined ? { dwell_ms: dwellMs } : {}),
                      });
                    }}
                    title="收起抽屉（Esc）"
                    aria-label="关闭笔记抽屉"
                    data-testid="close-note-drawer"
                  >
                    <X size={15} />
                  </button>
                </div>
              </header>

              {tabs.length > 1 && (
                <div className="mw-drawer-tabs" role="tablist">
                  {tabs.map((tab) => (
                    <div
                      key={tab.path}
                      role="tab"
                      aria-selected={tab.path === activePath}
                      className={`mw-tab ${tab.path === activePath ? "is-active" : ""}`}
                      onClick={() => void openNote(tab.path, undefined, "drawer")}
                    >
                      <span className="mw-tab-title">
                        {tab.dirty && <span className="mw-dirty-dot" aria-label="未保存" />}
                        {tab.title}
                      </span>
                      <button
                        type="button"
                        className="mw-tab-close"
                        onClick={(e) => {
                          e.stopPropagation();
                          closeTab(tab.path);
                        }}
                        aria-label={`关闭 ${tab.title}`}
                      >
                        <X size={11} />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <div className="mw-drawer-body">
                {!activeDoc ? (
                  <div className="mw-drawer-empty">
                    <div className="mw-drawer-empty-icon" aria-hidden="true">
                      <FileText size={22} />
                    </div>
                    <p>
                      按 <kbd className="mw-kbd-hint">⌘N</kbd> 立即新建一条 #tmp 随手笔记，或按{" "}
                      <kbd className="mw-kbd-hint">⌘P</kbd> 搜索已有笔记。
                    </p>
                    <button
                      type="button"
                      className="mw-primary-btn"
                      onClick={() => void handleCreateNote()}
                    >
                      <FilePlus size={15} />
                      <span>新建 #tmp 笔记</span>
                    </button>
                  </div>
                ) : (
                  renderEditor(activeDoc, "drawer")
                )}
              </div>
            </aside>
          )}
        </div>
      </div>

      {/* Quick Open Modal */}
      {quickOpenVisible && (
        <div
          className="mw-modal-backdrop"
          onClick={() => closeQuickOpen("dismissed")}
          role="dialog"
          aria-modal="true"
          aria-label="快速切换笔记"
        >
          <div className="mw-quick-modal" onClick={(e) => e.stopPropagation()}>
            <div className="mw-quick-input-wrap">
              <Search size={15} className="mw-quick-input-icon" aria-hidden="true" />
              <input
                type="text"
                className="mw-quick-input"
                placeholder="输入文件名、标题或正文关键词…"
                value={quickQuery}
                onChange={(e) => {
                  quickQueryRef.current = e.target.value;
                  setQuickQuery(e.target.value);
                }}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setQuickIndex((i) => Math.min(i + 1, Math.max(0, quickHits.length - 1)));
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setQuickIndex((i) => Math.max(i - 1, 0));
                  } else if (e.key === "Enter" && quickHits[quickIndex]) {
                    e.preventDefault();
                    const hit = quickHits[quickIndex];
                    closeQuickOpen("opened");
                    trackEvent("note_action", { action: "quick_open_used" });
                    void openNote(hit.path);
                  }
                }}
                autoFocus
              />
              <kbd className="mw-kbd-hint">Esc</kbd>
            </div>
            <div className="mw-quick-list">
              {quickHits.map((hit, idx) => (
                <button
                  key={hit.path}
                  type="button"
                  className={`mw-result-item ${idx === quickIndex ? "is-active" : ""}`}
                  onClick={() => {
                    closeQuickOpen("opened");
                    trackEvent("note_action", { action: "quick_open_used" });
                    void openNote(hit.path);
                  }}
                >
                  <div className="mw-result-title">{hit.title}</div>
                  <div className="mw-result-path">{hit.path}</div>
                </button>
              ))}
              {quickHits.length === 0 && <p className="mw-muted mw-pad">没有找到匹配结果</p>}
            </div>
            <div className="mw-quick-footer" aria-hidden="true">
              <span>
                <kbd className="mw-kbd-hint">↑↓</kbd> 选择
              </span>
              <span>
                <kbd className="mw-kbd-hint">↵</kbd> 打开
              </span>
              <span>
                <kbd className="mw-kbd-hint">Esc</kbd> 关闭
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Desktop Vault Path Modal */}
      {showVaultInput && (
        <div
          className="mw-modal-backdrop"
          onClick={() => setShowVaultInput(false)}
          role="dialog"
          aria-modal="true"
          aria-label="打开本地目录"
        >
          <div className="mw-quick-modal mw-vault-modal" onClick={(e) => e.stopPropagation()}>
            <h3>打开本地 Markdown 目录</h3>
            <input
              type="text"
              className="mw-quick-input"
              placeholder="/Users/you/my_world"
              value={vaultPathDraft}
              onChange={(e) => setVaultPathDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && vaultPathDraft.trim()) {
                  void handleOpenVault(vaultPathDraft.trim());
                }
              }}
              autoFocus
            />
            <div className="mw-vault-modal-actions">
              <button
                type="button"
                className="mw-secondary-btn"
                onClick={() => setShowVaultInput(false)}
              >
                取消
              </button>
              <button
                type="button"
                className="mw-primary-btn"
                onClick={() => {
                  if (vaultPathDraft.trim()) void handleOpenVault(vaultPathDraft.trim());
                }}
              >
                打开
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Toast Stack */}
      {vaultError && !isDemoMode && (
        <div className="mw-error-banner" role="alert">
          {vaultError}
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
