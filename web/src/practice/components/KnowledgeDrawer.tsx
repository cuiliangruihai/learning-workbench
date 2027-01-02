import React, { useEffect, useRef, useState } from "react";
import { BookOpen, ExternalLink, FileText, X } from "lucide-react";
import { useDialogFocus } from "@/design-system";
import { formatPracticeError, practiceApi } from "../api";
import type { KnowledgeDoc } from "../types";
import { LazyRichText } from "./LazyRichText";

interface KnowledgeDrawerProps {
  title: string | null;
  onClose: () => void;
  onSelectTitle: (title: string) => void;
  onOpenInWorkbench?: (path: string, title: string) => void;
}

export const KnowledgeDrawer: React.FC<KnowledgeDrawerProps> = ({
  title,
  onClose,
  onSelectTitle,
  onOpenInWorkbench,
}) => {
  const [doc, setDoc] = useState<KnowledgeDoc | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const drawerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!title) {
      setDoc(null);
      setError(null);
      return;
    }
    let alive = true;
    setLoading(true);
    setError(null);
    practiceApi
      .getKnowledge(title)
      .then((res) => {
        if (!alive) return;
        setDoc(res);
      })
      .catch((err) => {
        if (!alive) return;
        setDoc(null);
        setError(formatPracticeError(err, "无法加载知识笔记，重试或在 Obsidian 中打开。"));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [title]);

  useDialogFocus({
    open: Boolean(title),
    containerRef: drawerRef,
    onClose,
  });

  if (!title) return null;

  const filePath = doc?.path || `knowledge/${title}.md`;
  const obsidianUri = `obsidian://open?vault=${encodeURIComponent("my_world")}&file=${encodeURIComponent(filePath)}`;

  return (
    <div className="pw-drawer-backdrop" onClick={onClose}>
      <aside
        ref={drawerRef}
        tabIndex={-1}
        className="pw-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={`知识笔记：${title}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="pw-drawer-header">
          <div className="pw-drawer-title-group">
            <BookOpen size={17} aria-hidden="true" />
            <div>
              <h3>{doc?.title || title}</h3>
              {doc?.tags.length ? (
                <div className="pw-drawer-tags">
                  {doc.tags.map((t) => (
                    <span key={t} className="pw-pill-subtle">
                      #{t}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
          <div className="pw-drawer-actions">
            {onOpenInWorkbench ? (
              <button
                type="button"
                className="pw-btn pw-btn-ghost pw-btn-sm"
                onClick={() => onOpenInWorkbench(filePath, doc?.title || title)}
              >
                <FileText size={14} aria-hidden="true" />
                <span>在工作台打开</span>
              </button>
            ) : null}
            <a
              className="pw-btn pw-btn-ghost pw-btn-sm"
              href={obsidianUri}
              target="_blank"
              rel="noreferrer"
            >
              <ExternalLink size={14} aria-hidden="true" />
              <span>在 Obsidian 打开</span>
            </a>
            <button
              type="button"
              className="pw-icon-btn"
              onClick={onClose}
              aria-label="关闭知识笔记"
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="pw-drawer-body">
          {loading ? (
            <p className="pw-muted">正在加载知识笔记…</p>
          ) : error ? (
            <div className="pw-empty-box">
              <p role="alert">{error}</p>
              <p className="pw-muted">若笔记位于其他目录，可在 Obsidian 中打开。</p>
            </div>
          ) : doc ? (
            <LazyRichText text={doc.content} onWikiClick={onSelectTitle} />
          ) : null}
        </div>
      </aside>
    </div>
  );
};
