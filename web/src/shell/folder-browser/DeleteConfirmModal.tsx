import React, { useEffect, useRef, useState } from "react";
import type { FolderEntry } from "@/contracts/types";

export interface DeleteConfirmModalProps {
  entry: FolderEntry | null;
  vaultTrash?: boolean;
  onConfirm: (entry: FolderEntry) => Promise<void> | void;
  onCancel: () => void;
}

export function DeleteConfirmModal({
  entry,
  vaultTrash,
  onConfirm,
  onCancel,
}: DeleteConfirmModalProps): React.ReactElement | null {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!entry) return;
    setBusy(false);
    setError(null);
    cancelBtnRef.current?.focus();
  }, [entry]);

  useEffect(() => {
    if (!entry) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) {
        event.preventDefault();
        event.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [entry, busy, onCancel]);

  if (!entry) return null;

  const handleConfirm = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await onConfirm(entry);
    } catch (err) {
      setBusy(false);
      setError(err instanceof Error ? err.message : "无法移到废纸篓，请重试。");
      cancelBtnRef.current?.focus();
    }
  };

  return (
    <div
      className="mw-confirm-backdrop"
      data-testid="delete-confirm-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onCancel();
      }}
    >
      <div
        className="mw-confirm-modal"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="mw-delete-confirm-title"
        aria-describedby="mw-delete-confirm-detail"
      >
        <h3 id="mw-delete-confirm-title" className="mw-confirm-title">
          移到废纸篓
        </h3>
        <p id="mw-delete-confirm-detail" className="mw-confirm-detail">
          {entry.path}
          {vaultTrash && (
            <>
              <br />
              可从笔记目录下的 .trash 文件夹恢复。
            </>
          )}
        </p>
        {error && (
          <p className="mw-confirm-error" role="alert">
            {error}
          </p>
        )}
        <div className="mw-confirm-actions">
          <button
            ref={cancelBtnRef}
            type="button"
            className="mw-confirm-btn"
            disabled={busy}
            onClick={onCancel}
          >
            取消
          </button>
          <button
            type="button"
            className="mw-confirm-btn is-danger"
            disabled={busy}
            onClick={() => void handleConfirm()}
          >
            {busy ? "正在移入…" : "移到废纸篓"}
          </button>
        </div>
      </div>
    </div>
  );
}
