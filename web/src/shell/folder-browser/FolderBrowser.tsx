import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUp,
  BookOpen,
  Check,
  Columns2,
  ExternalLink,
  FileText,
  Folder,
  LayoutGrid,
  Pencil,
  Trash2,
} from "lucide-react";
import { getBackend, type WorkbenchBackend } from "@/contracts/ipc";
import type { FolderEntry, OpenTargetMode } from "@/contracts/types";
import { handleMenuKeyDown, isCoarsePointer, restoreFocus } from "@/design-system";
import { DeleteConfirmModal } from "./DeleteConfirmModal";
import "./folder-browser.css";

export interface FolderBrowserProps {
  folderPath: string;
  activeNotePath?: string | null;
  canvasPlacedPaths?: string[] | null;
  backend?: WorkbenchBackend;
  onNavigate: (folderPath: string) => void;
  onOpenNote: (path: string, mode: OpenTargetMode) => void | Promise<void>;
  onRenameRequest?: (entry: FolderEntry) => void | Promise<void>;
  onDeleted?: (path: string) => void;
  onNotify?: (message: string, tone?: "info" | "success" | "error") => void;
}

interface ContextMenuState {
  entry: FolderEntry;
  x: number;
  y: number;
}

const MAX_VISIBLE_TAGS = 3;

export function normalizeBrowserPath(raw: string): string {
  const cleaned = String(raw ?? "")
    .trim()
    .replace(/^\/+|\/+$/g, "");
  return cleaned;
}

export function getParentFolderPath(normPath: string): string | null {
  if (!normPath) return null;
  const slash = normPath.lastIndexOf("/");
  return slash < 0 ? "" : normPath.slice(0, slash);
}

function resolveClickOpenMode(
  event: Pick<
    React.MouseEvent | React.KeyboardEvent,
    "metaKey" | "ctrlKey" | "altKey" | "shiftKey"
  >,
): OpenTargetMode {
  if ((event.metaKey || event.ctrlKey) && event.altKey) {
    return event.shiftKey ? "new-window" : "split-right";
  }
  return "active";
}

function isDeleteShortcut(event: React.KeyboardEvent): boolean {
  if (event.repeat || event.ctrlKey || event.altKey || event.shiftKey) return false;
  if (!event.metaKey && event.key === "Delete") return true;
  return Boolean(event.metaKey && event.key === "Backspace");
}

function hasAnyModifier(event: React.KeyboardEvent): boolean {
  return Boolean(event.ctrlKey || event.metaKey || event.altKey || event.shiftKey);
}

function displayEntryName(entry: FolderEntry): string {
  if (entry.isDir) return entry.name;
  return entry.ext.toLowerCase() === "md" ? entry.name.replace(/\.md$/i, "") : entry.name;
}

function sortEntries(entries: readonly FolderEntry[]): FolderEntry[] {
  return [...entries].sort(
    (a, b) =>
      Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name, "zh-CN", { numeric: true }),
  );
}

function renderEntryIcon(entry: FolderEntry): React.ReactNode {
  if (entry.isDir) return <Folder size={15} aria-hidden="true" />;
  const ext = entry.ext.toLowerCase();
  if (ext === "pdf") return <BookOpen size={15} aria-hidden="true" />;
  if (ext === "canvas") return <LayoutGrid size={15} aria-hidden="true" />;
  return <FileText size={15} aria-hidden="true" />;
}

export function FolderBrowser(props: FolderBrowserProps): React.ReactElement {
  const {
    folderPath,
    activeNotePath = null,
    canvasPlacedPaths = null,
    backend: injectedBackend,
    onNavigate,
    onOpenNote,
    onRenameRequest,
    onDeleted,
    onNotify,
  } = props;

  const backend = injectedBackend ?? getBackend();
  const normPath = normalizeBrowserPath(folderPath);
  const parentPath = getParentFolderPath(normPath);

  const [entries, setEntries] = useState<FolderEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [onlyUnplacedInCanvas, setOnlyUnplacedInCanvas] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<FolderEntry | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);

  const placedSet = useMemo(
    () => (canvasPlacedPaths ? new Set(canvasPlacedPaths) : null),
    [canvasPlacedPaths],
  );
  const visibleEntries = useMemo(() => {
    if (!onlyUnplacedInCanvas || !placedSet) return entries;
    return entries.filter((e) => e.isDir || !placedSet.has(e.path));
  }, [entries, onlyUnplacedInCanvas, placedSet]);

  const rowRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const upBtnRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const menuTriggerRef = useRef<HTMLElement | null>(null);
  const deleteFocusIndexRef = useRef<number>(-1);
  const onNotifyRef = useRef(onNotify);
  onNotifyRef.current = onNotify;

  const loadFolder = useCallback(async () => {
    try {
      const raw = await backend.listFolder(normPath);
      setEntries(sortEntries(raw));
    } catch (err) {
      console.warn("[FolderBrowser] listFolder failed:", err);
      setEntries([]);
      onNotifyRef.current?.("无法读取目录，重新打开笔记目录或重试。", "error");
    } finally {
      setLoading(false);
    }
  }, [backend, normPath]);

  useEffect(() => {
    setLoading(true);
    setContextMenu(null);
    let cancelled = false;
    void loadFolder().then(() => {
      if (cancelled) return;
    });
    const unsub = backend.onVaultChange(() => {
      if (!cancelled) void loadFolder();
    });
    return () => {
      cancelled = true;
      unsub();
    };
  }, [backend, loadFolder]);

  // Focus entry & dismiss context menu on outside interaction, focus loss, or Escape
  useEffect(() => {
    if (!contextMenu) return;
    if (isCoarsePointer()) {
      menuRef.current?.focus({ preventScroll: true });
    } else {
      menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus({
        preventScroll: true,
      });
    }
    const handlePointerDown = (event: PointerEvent) => {
      if (menuRef.current && menuRef.current.contains(event.target as Node)) return;
      setContextMenu(null);
    };
    const handleFocusIn = (event: FocusEvent) => {
      if (menuRef.current && menuRef.current.contains(event.target as Node)) return;
      setContextMenu(null);
    };
    window.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("focusin", handleFocusIn);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("focusin", handleFocusIn);
    };
  }, [contextMenu]);

  const segments = useMemo(() => (normPath ? normPath.split("/").filter(Boolean) : []), [normPath]);

  const handleConfirmDelete = useCallback(
    async (entry: FolderEntry) => {
      const idx = deleteFocusIndexRef.current;
      await backend.trashPath(entry.path);
      setPendingDelete(null);
      onDeleted?.(entry.path);
      onNotify?.(`已移到废纸篓：${entry.name}`, "info");
      await loadFolder();
      window.requestAnimationFrame(() => {
        const validRows = rowRefs.current.filter((el): el is HTMLButtonElement =>
          Boolean(el && el.isConnected),
        );
        const nextRow = idx >= 0 ? validRows[Math.min(idx, validRows.length - 1)] : validRows[0];
        restoreFocus(nextRow, upBtnRef.current);
      });
    },
    [backend, loadFolder, onDeleted, onNotify],
  );

  const handleRowKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLButtonElement>, entry: FolderEntry, index: number) => {
      if (event.nativeEvent.isComposing) return;

      if (!hasAnyModifier(event) && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
        event.preventDefault();
        const nextIdx = index + (event.key === "ArrowDown" ? 1 : -1);
        const target = rowRefs.current[nextIdx];
        if (target) {
          target.focus();
          if (typeof target.scrollIntoView === "function") {
            target.scrollIntoView({ block: "nearest" });
          }
        }
        return;
      }

      if (event.key === "Enter") {
        event.preventDefault();
        if (entry.isDir) {
          onNavigate(entry.path);
        } else {
          void onOpenNote(entry.path, resolveClickOpenMode(event));
        }
        return;
      }

      if (!entry.isDir && isDeleteShortcut(event)) {
        event.preventDefault();
        event.stopPropagation();
        deleteFocusIndexRef.current = index;
        setPendingDelete(entry);
        return;
      }

      if (!hasAnyModifier(event) && event.key === "Backspace" && parentPath !== null) {
        event.preventDefault();
        onNavigate(parentPath);
      }
    },
    [onNavigate, onOpenNote, parentPath],
  );

  const openContextMenu = useCallback(
    (event: React.MouseEvent<HTMLElement>, entry: FolderEntry, index: number) => {
      if (entry.isDir) return;
      event.preventDefault();
      event.stopPropagation();
      menuTriggerRef.current = event.currentTarget;
      deleteFocusIndexRef.current = index;
      const menuWidth = 196;
      const menuHeight = 200;
      const x = Math.min(event.clientX, Math.max(8, window.innerWidth - menuWidth - 8));
      const y = Math.min(event.clientY, Math.max(8, window.innerHeight - menuHeight - 8));
      setContextMenu({ entry, x, y });
    },
    [],
  );

  return (
    <aside className="mw-folder-browser" aria-label="目录浏览器">
      <header className="mw-fb-toolbar">
        <button
          ref={upBtnRef}
          type="button"
          className="mw-fb-up-btn"
          aria-label="返回上级目录"
          title={parentPath === null ? "已在根目录" : `返回 ${parentPath || "根目录"}`}
          disabled={parentPath === null}
          onClick={() => {
            if (parentPath !== null) onNavigate(parentPath);
          }}
        >
          <ArrowUp size={15} aria-hidden="true" />
        </button>

        <nav className="mw-fb-breadcrumbs" aria-label="目录路径">
          {segments.length === 0 ? (
            <span className="mw-fb-crumb is-current" aria-current="location">
              /
            </span>
          ) : (
            <>
              <button
                type="button"
                className="mw-fb-crumb"
                title="根目录"
                onClick={() => onNavigate("")}
              >
                /
              </button>
              {segments.map((segment, idx) => {
                const targetPath = segments.slice(0, idx + 1).join("/");
                const isLast = idx === segments.length - 1;
                return (
                  <React.Fragment key={targetPath}>
                    {idx > 0 && (
                      <span className="mw-fb-sep" aria-hidden="true">
                        /
                      </span>
                    )}
                    {isLast ? (
                      <span
                        className="mw-fb-crumb is-current"
                        aria-current="location"
                        title={targetPath}
                      >
                        {segment}
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="mw-fb-crumb"
                        title={targetPath}
                        onClick={() => onNavigate(targetPath)}
                      >
                        {segment}
                      </button>
                    )}
                  </React.Fragment>
                );
              })}
            </>
          )}
        </nav>
      </header>

      <div className="mw-fb-list" role="list" data-testid="folder-browser-list">
        {placedSet && (
          <div className="mw-fb-canvas-filter">
            <label>
              <input
                type="checkbox"
                checked={onlyUnplacedInCanvas}
                onChange={(e) => setOnlyUnplacedInCanvas(e.target.checked)}
              />
              <span>仅显示未加入画布的文件</span>
            </label>
          </div>
        )}
        {!loading && visibleEntries.length === 0 ? (
          <div className="mw-fb-empty">
            {onlyUnplacedInCanvas ? "当前目录中的文件均已加入画布" : "空目录"}
          </div>
        ) : (
          visibleEntries.map((entry, idx) => {
            const isCurrent = !entry.isDir && entry.path === activeNotePath;
            const visibleTags = entry.tags.slice(0, MAX_VISIBLE_TAGS);
            const extraTagCount = Math.max(0, entry.tags.length - MAX_VISIBLE_TAGS);
            return (
              <div key={entry.path} className="mw-fb-entry" role="listitem">
                <button
                  ref={(el) => {
                    rowRefs.current[idx] = el;
                  }}
                  type="button"
                  className="mw-fb-item"
                  data-path={entry.path}
                  title={entry.path}
                  aria-current={isCurrent ? "true" : undefined}
                  onKeyDown={(e) => handleRowKeyDown(e, entry, idx)}
                  onClick={(e) => {
                    if (entry.isDir) {
                      onNavigate(entry.path);
                    } else {
                      void onOpenNote(entry.path, resolveClickOpenMode(e));
                    }
                  }}
                  onAuxClick={(e) => {
                    if (e.button === 1 && !entry.isDir) {
                      e.preventDefault();
                      void onOpenNote(entry.path, "tab");
                    }
                  }}
                  onContextMenu={(e) => openContextMenu(e, entry, idx)}
                >
                  <span className="mw-fb-item-icon">{renderEntryIcon(entry)}</span>
                  <span className="mw-fb-item-body">
                    <span className="mw-fb-item-title-row">
                      <span className="mw-fb-item-name">{displayEntryName(entry)}</span>
                      {entry.humanReviewed === true && (
                        <span
                          className="mw-fb-reviewed"
                          role="img"
                          aria-label="已人工审核"
                          title="已人工审核"
                        >
                          <Check size={14} aria-hidden="true" />
                        </span>
                      )}
                    </span>
                    {visibleTags.length > 0 && (
                      <span className="mw-fb-tags">
                        {visibleTags.map((tag) => (
                          <span key={tag} className="mw-fb-tag">
                            #{tag}
                          </span>
                        ))}
                        {extraTagCount > 0 && <span className="mw-fb-tag">+{extraTagCount}</span>}
                      </span>
                    )}
                  </span>
                </button>

                {!entry.isDir && (
                  <button
                    type="button"
                    className="mw-fb-delete-btn"
                    aria-label={`移到废纸篓：${entry.name}`}
                    title={`移到废纸篓：${entry.name}`}
                    onClick={() => {
                      deleteFocusIndexRef.current = idx;
                      setPendingDelete(entry);
                    }}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                )}
              </div>
            );
          })
        )}
      </div>

      {contextMenu && (
        <div
          ref={menuRef}
          tabIndex={-1}
          className="mw-fb-context-menu"
          role="menu"
          aria-label="文件操作"
          style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
          onKeyDown={(e) =>
            handleMenuKeyDown(e, menuRef.current, () => {
              setContextMenu(null);
              window.requestAnimationFrame(() => restoreFocus(menuTriggerRef.current));
            })
          }
        >
          <button
            type="button"
            role="menuitem"
            className="mw-fb-context-item"
            onClick={() => {
              const target = contextMenu.entry;
              setContextMenu(null);
              void onOpenNote(target.path, "active");
            }}
          >
            <FileText size={14} aria-hidden="true" />
            <span>打开</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="mw-fb-context-item"
            onClick={() => {
              const target = contextMenu.entry;
              setContextMenu(null);
              void onOpenNote(target.path, "split-right");
            }}
          >
            <Columns2 size={14} aria-hidden="true" />
            <span>在另一栏对照打开</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="mw-fb-context-item"
            onClick={() => {
              const target = contextMenu.entry;
              setContextMenu(null);
              void onOpenNote(target.path, "new-window");
            }}
          >
            <ExternalLink size={14} aria-hidden="true" />
            <span>在独立窗口打开</span>
          </button>
          <div className="mw-fb-context-sep" role="separator" />
          <button
            type="button"
            role="menuitem"
            className="mw-fb-context-item"
            onClick={() => {
              const target = contextMenu.entry;
              setContextMenu(null);
              void onRenameRequest?.(target);
            }}
          >
            <Pencil size={14} aria-hidden="true" />
            <span>重命名…</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="mw-fb-context-item is-danger"
            onClick={() => {
              const target = contextMenu.entry;
              setContextMenu(null);
              setPendingDelete(target);
            }}
          >
            <Trash2 size={14} aria-hidden="true" />
            <span>移到废纸篓…</span>
          </button>
        </div>
      )}

      <DeleteConfirmModal
        entry={pendingDelete}
        vaultTrash={backend.kind === "web-fs"}
        onConfirm={handleConfirmDelete}
        onCancel={() => setPendingDelete(null)}
      />
    </aside>
  );
}
