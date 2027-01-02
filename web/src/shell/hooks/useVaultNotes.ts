import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { classifyErrorKind, countBucket, trackEvent, trackException } from "@/analytics";
import type { WorkbenchBackend } from "@/contracts/ipc";
import type {
  BacklinkEntry,
  FolderEntry,
  NoteDocument,
  NoteRecord,
  OpenTargetMode,
  SearchHit,
  VaultStats,
} from "@/contracts/types";
import { restoreFocus } from "@/design-system";
import type { EditorMode } from "@/editor/EditorModeSwitch";
import { formatUiError, type ToastEntry } from "./useToasts";

export interface OpenTab {
  path: string;
  title: string;
  dirty: boolean;
}

export interface ConflictBanner {
  path: string;
  diskContent: string;
}

const NEW_NOTE_FOLDER = "knowledge";
const NEW_NOTE_TEMPLATE = `---\ntags:\n  - tmp\nhuman_reviewed: false\n---\n\n`;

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

export interface UseVaultNotesOptions {
  backend: WorkbenchBackend;
  realBackend: WorkbenchBackend;
  isDemoMode: boolean;
  setIsDemoMode: (value: boolean) => void;
  desktop: boolean;
  injectedBackend: WorkbenchBackend | undefined;
  initialNotePath: string | null;
  leftTab: "files" | "search" | "filter";
  detachedRef: RefObject<Window | null>;
  mainViewRef: RefObject<string>;
  drawerOpenedAtRef: RefObject<number | null>;
  drawerTriggerRef: RefObject<HTMLButtonElement | null>;
  sidebarSearchSessionRef: RefObject<{ startedAt: number; interacted: boolean } | null>;
  markDrawerOpened: () => void;
  setDrawerOpen: (open: boolean) => void;
  setShowVaultInput: (open: boolean) => void;
  onEnterEditorView: () => void;
  onEnsureEditableMode: () => void;
  notify: (message: string, tone?: ToastEntry["tone"]) => void;
}

export function useVaultNotes({
  backend,
  realBackend,
  isDemoMode,
  setIsDemoMode,
  desktop,
  injectedBackend,
  initialNotePath,
  leftTab,
  detachedRef,
  mainViewRef,
  drawerOpenedAtRef,
  drawerTriggerRef,
  sidebarSearchSessionRef,
  markDrawerOpened,
  setDrawerOpen,
  setShowVaultInput,
  onEnterEditorView,
  onEnsureEditableMode,
  notify,
}: UseVaultNotesOptions) {
  const [vaultStats, setVaultStats] = useState<VaultStats | null>(null);
  const [vaultError, setVaultError] = useState<string | null>(null);
  const [notes, setNotes] = useState<NoteRecord[]>([]);
  const [allProperties, setAllProperties] = useState<string[]>([]);
  const [folderPath, setFolderPath] = useState("");
  const [tabs, setTabs] = useState<OpenTab[]>([]);
  const [activePath, setActivePath] = useState<string | null>(null);
  const [activeDoc, setActiveDoc] = useState<NoteDocument | null>(null);
  const [conflict, setConflict] = useState<ConflictBanner | null>(null);
  const [backlinks, setBacklinks] = useState<BacklinkEntry[]>([]);
  const [vaultGeneration, setVaultGeneration] = useState(0);

  const [searchText, setSearchText] = useState("");
  const [searchHits, setSearchHits] = useState<SearchHit[]>([]);
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [selectedProp, setSelectedProp] = useState<string | null>(null);

  const activePathRef = useRef<string | null>(null);
  const activeDocRef = useRef<NoteDocument | null>(null);
  const draftContentRef = useRef("");
  const dirtyPathsRef = useRef<Set<string>>(new Set());
  const dirtySinceRef = useRef<Map<string, number>>(new Map());
  const notesRef = useRef<NoteRecord[]>([]);
  const vaultStatsRef = useRef<VaultStats | null>(null);
  const searchTextRef = useRef(searchText);
  const searchHitsRef = useRef<SearchHit[]>(searchHits);

  activePathRef.current = activePath;
  activeDocRef.current = activeDoc;
  notesRef.current = notes;
  vaultStatsRef.current = vaultStats;
  searchTextRef.current = searchText;
  searchHitsRef.current = searchHits;

  const refreshMetadata = useCallback(async (): Promise<NoteRecord[] | null> => {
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
      return noteList;
    } catch (err) {
      setVaultError(formatUiError(err, "无法读取笔记目录，重新打开目录后重试。"));
      return null;
    }
  }, [backend]);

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
        if (detachedRef.current) {
          detachedRef.current.focus();
          return;
        }
        const doc = await backend.readNote(path);
        if (detachedRef.current) return;
        setTabs((prev) => {
          if (prev.some((t) => t.path === doc.path)) return prev;
          return [...prev, { path: doc.path, title: doc.meta.title, dirty: false }];
        });
        setActivePath(doc.path);
        setActiveDoc(doc);
        draftContentRef.current = doc.content;
        setConflict(null);
        dirtyPathsRef.current.delete(doc.path);
        dirtySinceRef.current.delete(doc.path);
        void loadBacklinks(doc.path);

        if (
          presentation === "fullscreen" ||
          (presentation === "auto" && mainViewRef.current === "editor")
        ) {
          drawerOpenedAtRef.current = null;
          onEnterEditorView();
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
        notify(formatUiError(err, "无法打开笔记，确认文件未被移动或重新打开目录后重试。"), "error");
      }
    },
    [
      backend,
      detachedRef,
      drawerOpenedAtRef,
      loadBacklinks,
      mainViewRef,
      markDrawerOpened,
      notify,
      onEnterEditorView,
      setDrawerOpen,
    ],
  );

  const saveContent = useCallback(
    async (content: string, path: string) => {
      try {
        if (detachedRef.current) return;
        const updated = await backend.writeNote(path, content);
        if (
          activePathRef.current === path &&
          dirtyPathsRef.current.has(path) &&
          draftContentRef.current !== content
        )
          return;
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
        notify(formatUiError(err, "无法保存笔记，检查目录写入权限后重试。"), "error");
      }
    },
    [backend, detachedRef, notify, refreshMetadata],
  );

  const handleContentChange = useCallback((nextContent: string, path: string) => {
    if (!dirtySinceRef.current.has(path)) {
      dirtySinceRef.current.set(path, performance.now());
    }
    draftContentRef.current = nextContent;
    if (dirtyPathsRef.current.has(path)) return;
    dirtyPathsRef.current.add(path);
    setTabs((prev) => {
      const target = prev.find((t) => t.path === path);
      if (!target || target.dirty) return prev;
      return prev.map((t) => (t.path === path ? { ...t, dirty: true } : t));
    });
  }, []);

  const closeTab = useCallback(
    (path: string, focusContainer?: HTMLDivElement | null) => {
      const closedIdx = tabs.findIndex((t) => t.path === path);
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
            draftContentRef.current = "";
            setBacklinks([]);
          }
        }
        return nextTabs;
      });
      dirtyPathsRef.current.delete(path);
      dirtySinceRef.current.delete(path);
      if (focusContainer && closedIdx >= 0) {
        window.requestAnimationFrame(() => {
          const remaining = [...focusContainer.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
          const nextTab = remaining[Math.min(closedIdx, remaining.length - 1)];
          restoreFocus(nextTab, drawerTriggerRef.current);
        });
      }
    },
    [drawerTriggerRef, openNote, tabs],
  );

  const handleOpenVault = useCallback(
    async (explicitPath?: string) => {
      if (detachedRef.current) {
        detachedRef.current.focus();
        return;
      }
      const startedAt = performance.now();
      try {
        const stats = await realBackend.openVault(explicitPath);
        setIsDemoMode(false);
        setNotes([]);
        setVaultGeneration((n) => n + 1);
        setVaultStats(stats);
        setVaultError(null);
        setShowVaultInput(false);
        setTabs([]);
        setActivePath(null);
        setActiveDoc(null);
        draftContentRef.current = "";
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
        const uiMsg = formatUiError(err, "无法打开笔记目录，检查路径和读写权限后重试。");
        setVaultError(uiMsg);
        notify(uiMsg, "error");
      }
    },
    [detachedRef, notify, realBackend, setIsDemoMode, setShowVaultInput],
  );

  const handleCreateNote = useCallback(async () => {
    if (detachedRef.current) {
      detachedRef.current.focus();
      return;
    }
    if (!vaultStatsRef.current) {
      notify("先打开笔记目录，再新建笔记。", "info");
      return;
    }
    const title = pickUniqueNoteTitle(notesRef.current);
    try {
      const doc = await backend.createNote(NEW_NOTE_FOLDER, title, NEW_NOTE_TEMPLATE);
      notesRef.current = [...notesRef.current, doc.meta];
      setNotes((prev) => [...prev, doc.meta]);
      onEnsureEditableMode();
      await openNote(doc.path);
      void refreshMetadata();
      trackEvent("note_action", { action: "create" });
      notify(`已新建笔记「${doc.meta.title}」`, "success");
    } catch (err) {
      notify(formatUiError(err, "无法新建笔记，检查目录写入权限后重试。"), "error");
    }
  }, [backend, detachedRef, notify, onEnsureEditableMode, openNote, refreshMetadata]);

  const handleRenameEntry = useCallback(
    async (entry: FolderEntry) => {
      const nextName = window.prompt(
        `重命名「${entry.name}」（不会更新其他笔记中的反向链接）`,
        entry.name,
      );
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
        notify(formatUiError(err, "无法重命名文件，检查文件名后重试。"), "error");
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
      const create = window.confirm(`目录中未找到「${targetPart}」，要新建这篇笔记吗？`);
      if (create) {
        const folder = activePathRef.current?.includes("/")
          ? activePathRef.current.slice(0, activePathRef.current.lastIndexOf("/"))
          : folderPath;
        try {
          const created = await backend.createNote(folder, targetPart.trim(), "");
          await refreshMetadata();
          await openNote(created.path);
        } catch (err) {
          notify(formatUiError(err, "无法新建笔记，检查目录写入权限后重试。"), "error");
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

  const resolveConflictDisk = useCallback(() => {
    if (!conflict) return;
    dirtyPathsRef.current.delete(conflict.path);
    dirtySinceRef.current.delete(conflict.path);
    draftContentRef.current = conflict.diskContent;
    setActiveDoc((prev) => (prev ? { ...prev, content: conflict.diskContent } : prev));
    setConflict(null);
    setTabs((prev) => prev.map((t) => (t.path === conflict.path ? { ...t, dirty: false } : t)));
    trackEvent("note_action", { action: "conflict_resolved", resolution: "disk" });
  }, [conflict]);

  const resolveConflictLocal = useCallback(() => {
    setConflict(null);
    trackEvent("note_action", { action: "conflict_resolved", resolution: "local" });
  }, []);

  const applyDetachedSessionReturn = useCallback(
    (
      path: string,
      returned: { doc: NoteDocument; text: string; dirty: boolean; mode: EditorMode },
      setEditorMode: (mode: EditorMode) => void,
    ) => {
      setActiveDoc(returned.doc);
      setEditorMode(returned.mode);
      draftContentRef.current = returned.text;
      if (returned.dirty) dirtyPathsRef.current.add(path);
      else {
        dirtyPathsRef.current.delete(path);
        dirtySinceRef.current.delete(path);
      }
      setTabs((list) =>
        list.map((t) =>
          t.path === path ? { ...t, dirty: returned.dirty, title: returned.doc.meta.title } : t,
        ),
      );
      markDrawerOpened();
      setDrawerOpen(true);
    },
    [markDrawerOpened, setDrawerOpen],
  );

  // Desktop Tauri: switch out of Demo Mode once Rust opens default local vault.
  useEffect(() => {
    if (!desktop || injectedBackend || initialNotePath || !isDemoMode) return;
    let active = true;
    let unlisten: (() => void) | null = null;

    const activateIfReady = () => {
      void realBackend
        .getVaultStats()
        .then(() => {
          if (!active || detachedRef.current || dirtyPathsRef.current.size > 0) return;
          setIsDemoMode(false);
        })
        .catch(() => {});
    };

    activateIfReady();
    void import("@tauri-apps/api/event")
      .then(({ listen }) => listen("vault://ready", () => activateIfReady()))
      .then((fn) => {
        if (active) unlisten = fn;
        else fn();
      })
      .catch(() => {});

    return () => {
      active = false;
      if (unlisten) unlisten();
    };
  }, [
    desktop,
    detachedRef,
    initialNotePath,
    injectedBackend,
    isDemoMode,
    realBackend,
    setIsDemoMode,
  ]);

  // Initial vault load
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (isDemoMode || vaultGeneration) {
        const list = await refreshMetadata();
        if (
          !cancelled &&
          vaultGeneration > 0 &&
          !activePathRef.current &&
          list &&
          list.length > 0
        ) {
          await openNote(
            list[0].path,
            undefined,
            mainViewRef.current === "editor" ? "fullscreen" : "drawer",
          );
        }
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
    mainViewRef,
    openNote,
    refreshMetadata,
    vaultGeneration,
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
            if (detachedRef.current || dirtyPathsRef.current.has(cur)) {
              setConflict({ path: cur, diskContent: diskDoc.content });
              trackEvent("note_action", { action: "conflict_detected" });
            } else {
              setActiveDoc(diskDoc);
              draftContentRef.current = diskDoc.content;
              setConflict(null);
              void loadBacklinks(cur);
              notify("笔记已在外部更新，已重新加载。", "info");
            }
          } catch {
            // ignore transient partial write errors
          }
        })();
      }
      if (cur && ev.path === cur && ev.kind === "deleted") {
        notify("当前笔记已在外部移走或删除，可复制内容另存或关闭标签页。", "error");
      }
    });
  }, [backend, detachedRef, loadBacklinks, notify, refreshMetadata]);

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
  }, [backend, leftTab, searchText, sidebarSearchSessionRef, vaultStats]);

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
  const hasDirtyNotes = tabs.some((t) => t.dirty);

  return {
    vaultStats,
    vaultError,
    notes,
    allProperties,
    folderPath,
    setFolderPath,
    tabs,
    activePath,
    activeDoc,
    conflict,
    setConflict,
    backlinks,
    searchText,
    setSearchText,
    searchHits,
    selectedTag,
    setSelectedTag,
    selectedProp,
    setSelectedProp,
    tagCounts,
    filteredNotes,
    hasActiveFilter,
    hasDirtyNotes,
    activePathRef,
    activeDocRef,
    draftContentRef,
    dirtyPathsRef,
    dirtySinceRef,
    notesRef,
    searchTextRef,
    searchHitsRef,
    refreshMetadata,
    openNote,
    saveContent,
    handleContentChange,
    closeTab,
    handleOpenVault,
    handleCreateNote,
    handleRenameEntry,
    handleOpenWikiLink,
    resolveAssetUrl,
    resolveConflictDisk,
    resolveConflictLocal,
    applyDetachedSessionReturn,
  };
}
