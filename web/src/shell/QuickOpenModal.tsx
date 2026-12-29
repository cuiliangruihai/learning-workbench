import React, { useEffect, useRef, useState } from "react";
import { Search } from "lucide-react";
import { queryLenBucket, smallCountBucket, trackEvent } from "@/analytics";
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
  const [index, setIndex] = useState(0);

  const openedAtRef = useRef<number | null>(null);
  const queryRef = useRef("");
  const hitsRef = useRef<SearchHit[]>([]);
  queryRef.current = query;
  hitsRef.current = hits;

  useEffect(() => {
    if (open) {
      openedAtRef.current = performance.now();
      queryRef.current = "";
      setQuery("");
      setIndex(0);
      return;
    }
    if (openedAtRef.current !== null) {
      const openedAt = openedAtRef.current;
      openedAtRef.current = null;
      trackEvent("search_ended", {
        surface: "quick_open",
        query_len_bucket: queryLenBucket(queryRef.current.trim().length),
        result_count_bucket: smallCountBucket(hitsRef.current.length),
        outcome: "dismissed",
        duration_ms: Math.max(0, Math.round(performance.now() - openedAt)),
      });
    }
  }, [open]);

  useEffect(() => {
    if (!open || !vaultStats) return;
    let active = true;
    const timer = window.setTimeout(() => {
      void backend
        .searchVault({
          text: query,
          limit: 30,
          sortBy: query.trim() ? "relevance" : "mtime",
        })
        .then((nextHits) => {
          if (!active) return;
          hitsRef.current = nextHits;
          setHits(nextHits);
          setIndex(0);
        })
        .catch(() => {
          if (active) setHits([]);
        });
    }, 60);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [backend, open, query, vaultStats]);

  if (!open) return null;

  const commitSelection = (path: string) => {
    if (openedAtRef.current !== null) {
      const openedAt = openedAtRef.current;
      openedAtRef.current = null;
      trackEvent("search_ended", {
        surface: "quick_open",
        query_len_bucket: queryLenBucket(queryRef.current.trim().length),
        result_count_bucket: smallCountBucket(hitsRef.current.length),
        outcome: "opened",
        duration_ms: Math.max(0, Math.round(performance.now() - openedAt)),
      });
    }
    trackEvent("note_action", { action: "quick_open_used" });
    onSelectPath(path);
  };

  return (
    <div
      className="mw-modal-backdrop"
      onClick={onDismiss}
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
            placeholder="搜索笔记…"
            value={query}
            onChange={(e) => {
              queryRef.current = e.target.value;
              setQuery(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setIndex((i) => Math.min(i + 1, Math.max(0, hits.length - 1)));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setIndex((i) => Math.max(i - 1, 0));
              } else if (e.key === "Enter" && hits[index]) {
                e.preventDefault();
                commitSelection(hits[index].path);
              }
            }}
            autoFocus
          />
          <kbd className="mw-kbd-hint">Esc</kbd>
        </div>
        <div className="mw-quick-list">
          {hits.map((hit, idx) => (
            <button
              key={hit.path}
              type="button"
              className={`mw-result-item ${idx === index ? "is-active" : ""}`}
              onClick={() => commitSelection(hit.path)}
            >
              <div className="mw-result-title">{hit.title}</div>
              <div className="mw-result-path">{hit.path}</div>
            </button>
          ))}
          {hits.length === 0 && <p className="mw-muted mw-pad">没有找到匹配结果</p>}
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
  );
});
