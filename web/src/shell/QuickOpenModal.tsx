import React, { useEffectEvent, useId, useLayoutEffect, useRef, useState } from "react";
import { Search } from "lucide-react";
import { queryLenBucket, smallCountBucket, trackEvent } from "@/analytics";
import { isCoarsePointer } from "@/design-system";
import type { WorkbenchBackend } from "@/contracts/ipc";
import type { SearchHit, VaultStats } from "@/contracts/types";

export interface QuickOpenModalProps {
  open: boolean;
  backend: WorkbenchBackend;
  vaultStats: VaultStats | null;
  onDismiss: () => void;
  onSelectPath: (path: string) => void;
}

export const QuickOpenModal = React.memo(function QuickOpenModal({
  open,
  backend,
  vaultStats,
  onDismiss,
  onSelectPath,
}: QuickOpenModalProps) {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [status, setStatus] = useState<"pending" | "ready" | "failed">("pending");
  const [index, setIndex] = useState(0);
  const [retry, setRetry] = useState(0);
  const pending = status === "pending";
  const selected = pending ? undefined : hits[index];
  const listId = useId();
  const modalRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  const activeRef = useRef<HTMLButtonElement>(null);
  const submitPending = useRef<(() => void) | null>(null);
  const openedAtRef = useRef<number | null>(null);

  function finishSearch(outcome: "opened" | "dismissed", count: number) {
    const openedAt = openedAtRef.current;
    if (openedAt === null) return;
    openedAtRef.current = null;
    trackEvent("search_ended", {
      surface: "quick_open",
      query_len_bucket: queryLenBucket(query.trim().length),
      result_count_bucket: smallCountBucket(count),
      outcome,
      duration_ms: Math.max(0, Math.round(performance.now() - openedAt)),
    });
  }

  function commitSelection(path: string, count = hits.length) {
    finishSearch("opened", count);
    trackEvent("note_action", { action: "quick_open_used" });
    onSelectPath(path);
  }

  const recordDismissal = useEffectEvent(() =>
    finishSearch("dismissed", pending ? 0 : hits.length),
  );
  useLayoutEffect(() => {
    if (!open) {
      recordDismissal();
      setQuery("");
      return;
    }
    openedAtRef.current = performance.now();
    const previous = document.activeElement;
    if (isCoarsePointer()) {
      modalRef.current?.focus({ preventScroll: true });
    } else {
      inputRef.current?.focus();
    }
    return () => {
      if (openedAtRef.current !== null && previous instanceof HTMLElement) {
        previous.focus({ preventScroll: true });
      }
    };
  }, [open]);

  const openFirstHit = useEffectEvent((matches: SearchHit[]) => {
    if (matches.length) commitSelection(matches[0].path, matches.length);
  });

  useLayoutEffect(() => {
    // Keep the previous rows in place during the debounce, with selection disabled.
    setStatus("pending");
    if (!open || !vaultStats) {
      setHits((previous) => (previous.length ? [] : previous));
      return;
    }
    setIndex(0);
    // Enter can arrive before the debounce fires or while this same request is in flight.
    let active = true;
    let started = false;
    let openFirst = false;
    const search = async () => {
      if (started) return;
      started = true;
      let matches: SearchHit[];
      try {
        matches = await backend.searchVault({
          text: query,
          limit: 30,
          sortBy: query.trim() ? "relevance" : "mtime",
        });
      } catch {
        if (active) {
          setHits([]);
          setStatus("failed");
        }
        return;
      }
      if (!active) return;
      setHits(matches);
      setStatus("ready");
      if (openFirst) openFirstHit(matches);
    };
    const timer = window.setTimeout(search, query.trim() ? 60 : 0);
    submitPending.current = () => {
      openFirst = true;
      window.clearTimeout(timer);
      void search();
    };
    return () => {
      active = false;
      submitPending.current = null;
      window.clearTimeout(timer);
    };
  }, [backend, open, query, retry, vaultStats]);

  useLayoutEffect(() => {
    if (selected) activeRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [selected]);

  if (!open) return null;

  return (
    <div className="mw-modal-backdrop" onClick={onDismiss}>
      <div
        ref={modalRef}
        tabIndex={-1}
        className="mw-quick-modal"
        role="dialog"
        aria-modal="true"
        aria-label="快速切换笔记"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Escape" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            e.stopPropagation();
            onDismiss();
            return;
          }
          if (e.key !== "Tab") return;
          e.preventDefault();
          if (e.target === inputRef.current && retryRef.current) retryRef.current.focus();
          else inputRef.current?.focus();
        }}
      >
        <div className="mw-quick-input-wrap">
          <Search size={15} className="mw-quick-input-icon" aria-hidden="true" />
          <input
            ref={inputRef}
            type="search"
            enterKeyHint="search"
            role="combobox"
            aria-label="搜索笔记"
            aria-autocomplete="list"
            aria-expanded={hits.length > 0}
            aria-controls={listId}
            aria-activedescendant={selected ? `${listId}-${index}` : undefined}
            className="mw-quick-input"
            placeholder="搜索笔记…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) {
                e.stopPropagation();
                return;
              }
              if (e.key === "ArrowDown") {
                e.preventDefault();
                if (selected) setIndex((i) => Math.min(i + 1, hits.length - 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                if (selected) setIndex((i) => Math.max(i - 1, 0));
              } else if (e.key === "Enter") {
                e.preventDefault();
                if (selected) commitSelection(selected.path);
                else if (pending) submitPending.current?.();
              }
            }}
          />
          <button
            type="button"
            tabIndex={-1}
            className="mw-quick-close-btn"
            aria-label="关闭快速切换"
            onClick={onDismiss}
          >
            <kbd className="mw-kbd-hint">Esc</kbd>
          </button>
        </div>
        <div
          className="mw-quick-list"
          id={listId}
          role="listbox"
          aria-label="笔记"
          aria-busy={!!vaultStats && pending}
        >
          {hits.map((hit, idx) => (
            <button
              key={hit.path}
              ref={idx === index ? activeRef : null}
              type="button"
              role="option"
              id={`${listId}-${idx}`}
              tabIndex={-1}
              disabled={pending}
              aria-selected={hit === selected}
              className={`mw-result-item ${hit === selected ? "is-active" : ""}`}
              onClick={() => commitSelection(hit.path)}
            >
              <div className="mw-result-title">{hit.title}</div>
              <div className="mw-result-path">{hit.path}</div>
            </button>
          ))}
        </div>
        {!vaultStats ? (
          <p className="mw-muted mw-pad">尚未打开笔记目录</p>
        ) : status === "failed" ? (
          <p className="mw-muted mw-pad" role="alert">
            搜索笔记失败。{" "}
            <button
              ref={retryRef}
              type="button"
              className="mw-link-btn"
              onClick={() => {
                inputRef.current?.focus();
                setRetry((n) => n + 1);
              }}
            >
              重试
            </button>
          </p>
        ) : (
          hits.length === 0 && (
            <p className="mw-muted mw-pad" role="status">
              {pending ? "搜索中…" : "没有匹配的笔记"}
            </p>
          )
        )}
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
  );
});
