import React, { useRef, useState } from "react";
import { ArrowLeft, BookOpenCheck, ExternalLink, RefreshCw } from "lucide-react";
import { smallCountBucket, trackEvent } from "@/analytics";
import type { Project } from "./projects";
import "./home.css";

export interface EnglishViewProps {
  project?: Project;
  onBackHome: () => void;
  onRefreshSummary: () => void;
  onTrackRefresh?: () => void;
}

const MANUAL_REFRESH_WINDOW_MS = 30_000;

export const EnglishView: React.FC<EnglishViewProps> = ({
  project,
  onBackHome,
  onRefreshSummary,
  onTrackRefresh,
}) => {
  const summary = project?.today?.data;
  const url = project?.availability.status === "available" ? project.url : null;
  const [frameKey, setFrameKey] = useState(1);
  const lastRefreshAtRef = useRef<number | null>(null);
  const consecutiveRefreshRef = useRef(0);

  const handleReload = () => {
    if (onTrackRefresh) {
      onTrackRefresh();
    } else {
      const now = performance.now();
      const consecutive =
        lastRefreshAtRef.current !== null &&
        now - lastRefreshAtRef.current <= MANUAL_REFRESH_WINDOW_MS
          ? consecutiveRefreshRef.current + 1
          : 1;
      lastRefreshAtRef.current = now;
      consecutiveRefreshRef.current = consecutive;
      trackEvent("project_refresh_clicked", {
        source: "english",
        consecutive_count: consecutive,
      });
    }
    setFrameKey((k) => k + 1);
    onRefreshSummary();
  };

  const handleExternalOpen = () => {
    trackEvent("project_opened", {
      project_id: "english",
      source: "external_fallback",
      status_at_click: project?.availability.status ?? "loading",
      ...(summary ? { english_pending_bucket: smallCountBucket(summary.pending) } : {}),
    });
  };

  return (
    <div className="mw-english-view" data-testid="english-view">
      <header className="mw-english-bar">
        <div className="mw-english-bar-left">
          <button type="button" className="mw-topbar-btn mw-english-back-btn" onClick={onBackHome}>
            <ArrowLeft size={14} aria-hidden="true" />
            <span>返回待办</span>
          </button>
        </div>

        <div className="mw-english-bar-status">
          <BookOpenCheck size={14} className="mw-english-bar-icon" aria-hidden="true" />
          <strong>词汇内化</strong>
          <span className={`mw-source-pill ${summary ? "is-live" : "is-demo"}`}>
            {summary ? `今日剩余 ${summary.pending} 项` : "暂无进度"}
          </span>
        </div>

        <div className="mw-topbar-group mw-english-bar-right">
          <button
            type="button"
            className="mw-icon-btn mw-english-reload-btn"
            onClick={handleReload}
            title="重新加载词汇内化"
            aria-label="重新加载词汇内化"
          >
            <RefreshCw
              key={frameKey}
              size={14}
              className={frameKey > 1 ? "mw-spin-once" : undefined}
              aria-hidden="true"
            />
          </button>
          {url && (
            <a
              className="mw-topbar-btn mw-external-link"
              href={url}
              target="_blank"
              rel="noreferrer"
              title="在系统浏览器中打开"
              aria-label="在系统浏览器中打开"
              onClick={handleExternalOpen}
            >
              <ExternalLink size={13.5} aria-hidden="true" />
              <span className="mw-external-link-label">浏览器打开</span>
            </a>
          )}
        </div>
      </header>

      {url && new URL(url).hostname === "[::1]" ? (
        <div className="mw-english-offline">
          <a
            className="mw-primary-btn"
            href={url}
            target="_blank"
            rel="noreferrer"
            onClick={handleExternalOpen}
          >
            在浏览器中打开英语练习
          </a>
        </div>
      ) : url ? (
        <iframe
          key={frameKey}
          src={url}
          title="词汇内化 · 英语学习工作台"
          className="mw-english-iframe"
        />
      ) : (
        <div className="mw-english-offline">
          <div className="mw-english-offline-card">
            <div className="mw-english-offline-badge" aria-hidden="true">
              <BookOpenCheck size={22} />
            </div>
            <h2>{project ? "英语项目未连接" : "正在检查英语项目…"}</h2>
            <p>{project?.availability.message}</p>
            <div className="mw-english-offline-actions">
              <button
                type="button"
                className="mw-primary-btn mw-english-offline-primary"
                onClick={handleReload}
              >
                <RefreshCw
                  key={`offline-${frameKey}`}
                  size={14}
                  className={frameKey > 1 ? "mw-spin-once" : undefined}
                  aria-hidden="true"
                />
                <span>重新检测</span>
              </button>
              <button
                type="button"
                className="mw-secondary-btn mw-english-offline-secondary"
                onClick={onBackHome}
              >
                返回今日待办
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
