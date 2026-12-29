import React, { useEffect, useRef, useState } from "react";
import {
  countDocumentStrokes,
  renderInkDocumentToCanvas,
  type InkDocumentV1,
} from "@/practice/ink";
import { resolveDocumentTheme, subscribeDocumentTheme, type ResolvedDocumentTheme } from "@/tablet";
import { practiceApi } from "../api";
import type { DataSourceMode } from "../types";

export { resolveDocumentTheme, subscribeDocumentTheme, type ResolvedDocumentTheme };

// Keep one history panel's worth of documents and their rendered stroke paths.
const MAX_CACHED_SNAPSHOTS = 6;
const snapshotCache = new Map<string, InkDocumentV1 | null>();
const inflightRequests = new Map<string, Promise<InkDocumentV1 | null>>();

function snapshotKey(source: DataSourceMode, snapshotId: string) {
  return `${source}::${snapshotId}`;
}

export function clearInkSnapshotCache(): void {
  snapshotCache.clear();
  inflightRequests.clear();
}

function rememberSnapshot(key: string, doc: InkDocumentV1 | null) {
  snapshotCache.delete(key);
  snapshotCache.set(key, doc);
  if (snapshotCache.size > MAX_CACHED_SNAPSHOTS) {
    const oldest = snapshotCache.keys().next().value;
    if (oldest !== undefined) snapshotCache.delete(oldest);
  }
}

function fetchSnapshotCached(
  source: DataSourceMode,
  snapshotId: string,
): Promise<InkDocumentV1 | null> {
  const key = snapshotKey(source, snapshotId);
  const existing = inflightRequests.get(key);
  if (existing) return existing;

  const pending = practiceApi[source]
    .getInkSnapshot(snapshotId)
    .then((res) => {
      const doc = res?.document ?? null;
      if (inflightRequests.get(key) === pending) rememberSnapshot(key, doc);
      return doc;
    })
    .catch(() => null)
    .finally(() => {
      if (inflightRequests.get(key) === pending) inflightRequests.delete(key);
    });

  inflightRequests.set(key, pending);
  return pending;
}

export interface InkSnapshotPreviewProps {
  source: DataSourceMode;
  snapshotId: string;
  alt?: string;
  className?: string;
  maxHeight?: number;
}

export const InkSnapshotPreview: React.FC<InkSnapshotPreviewProps> = ({
  source,
  snapshotId,
  alt = "手写演草快照",
  className = "",
  maxHeight = 260,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const key = snapshotKey(source, snapshotId);
  const [doc, setDoc] = useState(() => snapshotCache.get(key) ?? null);
  const [loading, setLoading] = useState(() => !snapshotCache.has(key));
  const [theme, setTheme] = useState<ResolvedDocumentTheme>(() => resolveDocumentTheme());

  useEffect(() => subscribeDocumentTheme(setTheme), []);

  useEffect(() => {
    const cached = snapshotCache.get(key);
    if (cached !== undefined) {
      rememberSnapshot(key, cached);
      setDoc(cached);
      setLoading(false);
      return;
    }

    let alive = true;
    setLoading(true);
    void fetchSnapshotCached(source, snapshotId).then((loaded) => {
      if (!alive) return;
      setDoc(loaded);
      setLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [key, source, snapshotId]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !doc || countDocumentStrokes(doc) === 0) return;
    try {
      renderInkDocumentToCanvas(canvas, doc, { theme, maxHeight });
    } catch {
      // Ignore canvas failures in minimal headless test DOMs
    }
  }, [doc, theme, maxHeight]);

  if (loading) {
    return (
      <div className={`pw-ink-preview-empty ${className}`} data-testid="ink-snapshot-preview">
        <span className="pw-muted">正在加载笔迹快照…</span>
      </div>
    );
  }

  if (!doc || countDocumentStrokes(doc) === 0) {
    return null;
  }

  return (
    <canvas
      ref={canvasRef}
      className={`pw-history-sketch-canvas ${className}`}
      aria-label={alt}
      data-testid="ink-snapshot-preview"
    />
  );
};
