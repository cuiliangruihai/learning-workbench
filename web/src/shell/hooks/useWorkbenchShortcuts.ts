import { useEffect, type RefObject } from "react";

function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  return /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent);
}

function isNewNoteShortcut(e: KeyboardEvent): boolean {
  if (e.altKey || e.shiftKey || e.key.toLowerCase() !== "n") return false;
  return isMacPlatform() ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
}

export interface UseWorkbenchShortcutsOptions {
  desktop: boolean;
  detachedRef: RefObject<Window | null>;
  quickOpenVisible: boolean;
  showVaultInput: boolean;
  drawerOpen: boolean;
  mainViewRef: RefObject<string>;
  activePathRef: RefObject<string | null>;
  draftContentRef: RefObject<string>;
  onToggleTerminal: () => void;
  onCreateNote: () => void;
  onToggleQuickOpen: () => void;
  onDismissQuickOpen: () => void;
  onSaveNote: (content: string, path: string) => void;
  onCloseVaultInput: () => void;
  onCloseDrawer: () => void;
}

export function useWorkbenchShortcuts({
  desktop,
  detachedRef,
  quickOpenVisible,
  showVaultInput,
  drawerOpen,
  mainViewRef,
  activePathRef,
  draftContentRef,
  onToggleTerminal,
  onCreateNote,
  onToggleQuickOpen,
  onDismissQuickOpen,
  onSaveNote,
  onCloseVaultInput,
  onCloseDrawer,
}: UseWorkbenchShortcutsOptions) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (desktop && e.ctrlKey && e.code === "Backquote" && !e.isComposing) {
        e.preventDefault();
        if (!e.repeat) onToggleTerminal();
        return;
      }
      if (e.target instanceof Element && e.target.closest(".md-tool")) return;
      if (
        detachedRef.current &&
        (e.metaKey || e.ctrlKey) &&
        ["p", "k", "n", "s"].includes(e.key.toLowerCase())
      ) {
        e.preventDefault();
        detachedRef.current.focus();
        return;
      }
      if (isNewNoteShortcut(e)) {
        e.preventDefault();
        onCreateNote();
        return;
      }
      const mod = e.metaKey || e.ctrlKey;
      if (mod && (e.key.toLowerCase() === "p" || e.key.toLowerCase() === "k")) {
        e.preventDefault();
        if (quickOpenVisible) {
          onDismissQuickOpen();
        } else {
          onToggleQuickOpen();
        }
        return;
      }
      if (mod && e.key.toLowerCase() === "s") {
        if (activePathRef.current) {
          e.preventDefault();
          onSaveNote(draftContentRef.current, activePathRef.current);
        }
        return;
      }
      if (e.key === "Escape") {
        if (quickOpenVisible) {
          e.preventDefault();
          onDismissQuickOpen();
          return;
        }
        if (showVaultInput) {
          e.preventDefault();
          onCloseVaultInput();
          return;
        }
        if (drawerOpen && mainViewRef.current !== "editor") {
          e.preventDefault();
          onCloseDrawer();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    activePathRef,
    desktop,
    detachedRef,
    draftContentRef,
    drawerOpen,
    mainViewRef,
    onCloseDrawer,
    onCloseVaultInput,
    onCreateNote,
    onDismissQuickOpen,
    onSaveNote,
    onToggleQuickOpen,
    onToggleTerminal,
    quickOpenVisible,
    showVaultInput,
  ]);
}
