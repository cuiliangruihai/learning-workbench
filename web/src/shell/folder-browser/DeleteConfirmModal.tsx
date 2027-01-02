import React, { useEffect, useId, useRef, useState } from "react";
import type { FolderEntry } from "@/contracts/types";
import { useDialogFocus } from "@/design-system";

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
  const modalRef = useRef<HTMLDivElement | null>(null);
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);
  const titleId = useId();
  const detailId = useId();

  useEffect(() => {
    if (!entry) return;
    setBusy(false);
    setError(null);
  }, [entry]);

  useDialogFocus({
    open: Boolean(entry),
    containerRef: modalRef,
    initialFocusRef: cancelBtnRef,
    onClose: () => {
      if (!busy) onCancel();
    },
    closeOnEscape: !busy,
    trapFocus: true,
    restoreOnClose: true,
  });

  if (!entry) return null;

  const handleConfirm = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await onConfirm(entry);
    } catch (err) {
      setBusy(false);
      console.warn("[DeleteConfirmModal] trash failed:", err);
      const msg =
        err instanceof Error && /[\u4e00-\u9fff]/.test(err.message)
          ? err.message
          : "无法移到废纸篓，检查文件权限后重试。";
      setError(msg);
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
        ref={modalRef}
        tabIndex={-1}
        className="mw-confirm-modal"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={detailId}
      >
        <h3 id={titleId} className="mw-confirm-title">
          将「{entry.name}」移到废纸篓？
        </h3>
        <p id={detailId} className="mw-confirm-detail">
          <span>{entry.path}</span>
          <br />
          {vaultTrash ? "移入后可从笔记目录下的 .trash 文件夹恢复。" : "移入后可从废纸篓恢复。"}
        </p>
        <p
          className={`wb-field-feedback mw-confirm-error${error ? " is-error" : ""}`}
          role={error ? "alert" : undefined}
        >
          {error ?? ""}
        </p>
        <div className="mw-confirm-actions">
          <button
            ref={cancelBtnRef}
            type="button"
            className="mw-confirm-btn"
            aria-disabled={busy || undefined}
            onClick={() => {
              if (!busy) onCancel();
            }}
          >
            保留文件
          </button>
          <button
            type="button"
            className="mw-confirm-btn is-danger"
            aria-disabled={busy || undefined}
            aria-busy={busy || undefined}
            onClick={() => void handleConfirm()}
          >
            <span className={`wb-btn-label-stack${busy ? " is-pending" : ""}`}>
              <span className="wb-btn-label-idle">移到废纸篓</span>
              {busy && <span className="wb-btn-spinner" aria-hidden="true" />}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
