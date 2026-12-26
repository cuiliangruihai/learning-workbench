import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { ChevronRight, Pencil } from "lucide-react";
import type { HeadingEntry } from "@/contracts/types";

export interface TocTreeNode {
  key: string;
  heading: HeadingEntry;
  index: number;
  depth: number;
  ancestorKeys: string[];
  children: TocTreeNode[];
}

export interface ScrollSpyInput {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  /** Heading positions relative to the scroller's top viewport edge (`headingRect.top - scrollerRect.top`). */
  headingOffsets: ReadonlyArray<{ index: number; top: number }>;
  /** Viewport threshold ratio (default 0.4 = 40% from top of scroller). */
  thresholdRatio?: number;
}

export interface ScrollSpyState {
  progress: number;
  activeIndex: number;
}

/**
 * Pure 40% scroll-spy and 0%–100% reading progress calculator matching Claude Editorial.
 */
export function computeScrollSpyState(input: ScrollSpyInput): ScrollSpyState {
  const { scrollTop, scrollHeight, clientHeight, headingOffsets, thresholdRatio = 0.4 } = input;
  const maxScroll = Math.max(0, scrollHeight - clientHeight);
  const progress =
    maxScroll > 1 ? Math.min(100, Math.max(0, Math.round((scrollTop / maxScroll) * 100))) : 100;

  if (headingOffsets.length === 0) {
    return { progress, activeIndex: -1 };
  }

  if (scrollTop < 4) {
    return { progress, activeIndex: headingOffsets[0].index };
  }

  if (maxScroll > 1 && progress === 100) {
    return { progress, activeIndex: headingOffsets[headingOffsets.length - 1].index };
  }

  const threshold = clientHeight * thresholdRatio;
  let activeIndex = headingOffsets[0].index;
  for (const item of headingOffsets) {
    if (item.top <= threshold) {
      activeIndex = item.index;
    } else {
      break;
    }
  }

  return { progress, activeIndex };
}

/**
 * Builds a collapsible nested tree from flat `NoteRecord.headings`.
 */
export function buildTocTree(headings: readonly HeadingEntry[]): TocTreeNode[] {
  const roots: TocTreeNode[] = [];
  const stack: TocTreeNode[] = [];
  const keyCounts = new Map<string, number>();

  for (let index = 0; index < headings.length; index++) {
    const heading = headings[index];
    while (stack.length > 0 && stack[stack.length - 1].heading.level >= heading.level) {
      stack.pop();
    }
    const parent = stack.length > 0 ? stack[stack.length - 1] : null;
    const displayText = heading.text.replace(/[\u00A0\s]+/g, " ").trim() || heading.text;
    const baseKey = `${heading.level}:${displayText}`;
    const occurrence = keyCounts.get(baseKey) ?? 0;
    keyCounts.set(baseKey, occurrence + 1);
    const key = `${baseKey}:${occurrence}`;

    const node: TocTreeNode = {
      key,
      heading: { ...heading, text: displayText },
      index,
      depth: parent ? parent.depth + 1 : 0,
      ancestorKeys: parent ? [...parent.ancestorKeys, parent.key] : [],
      children: [],
    };

    if (parent) {
      parent.children.push(node);
    } else {
      roots.push(node);
    }
    stack.push(node);
  }

  return roots;
}

function collectNodeByIndex(nodes: readonly TocTreeNode[], out: Map<number, TocTreeNode>): void {
  for (const node of nodes) {
    out.set(node.index, node);
    if (node.children.length > 0) collectNodeByIndex(node.children, out);
  }
}

export interface ArticleRailProps {
  title: string;
  notePath?: string;
  headings: readonly HeadingEntry[];
  activeHeadingIndex: number;
  progress: number;
  onScrollTop: () => void;
  onSelectHeading: (heading: HeadingEntry, index: number) => void;
  onRename?: () => void;
  honeycombSlot?: React.ReactNode;
  localMapSlot?: React.ReactNode;
  metadataSlot?: React.ReactNode;
  className?: string;
}

export const ArticleRail: React.FC<ArticleRailProps> = React.memo(function ArticleRail({
  title,
  notePath,
  headings,
  activeHeadingIndex,
  progress,
  onScrollTop,
  onSelectHeading,
  onRename,
  honeycombSlot,
  localMapSlot,
  metadataSlot,
  className,
}) {
  const titleId = useId();
  const navLabelId = useId();
  const clickTimerRef = useRef<number | null>(null);
  const [manualExpanded, setManualExpanded] = useState<Record<string, boolean>>({});

  // Reset manual collapse overrides when switching notes
  useEffect(() => {
    setManualExpanded({});
  }, [notePath, title]);

  useEffect(() => {
    return () => {
      if (clickTimerRef.current !== null) {
        window.clearTimeout(clickTimerRef.current);
      }
    };
  }, []);

  const tree = useMemo(() => buildTocTree(headings), [headings]);

  const activeAncestorSet = useMemo(() => {
    const map = new Map<number, TocTreeNode>();
    collectNodeByIndex(tree, map);
    const activeNode = map.get(activeHeadingIndex);
    const set = new Set<string>();
    if (activeNode) {
      set.add(activeNode.key);
      for (const k of activeNode.ancestorKeys) set.add(k);
    }
    return set;
  }, [tree, activeHeadingIndex]);

  const handleTitleClick = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      if (clickTimerRef.current !== null) {
        window.clearTimeout(clickTimerRef.current);
        clickTimerRef.current = null;
      }
      if (event.detail > 1) return;
      if (event.detail === 0 || !onRename) {
        onScrollTop();
        return;
      }
      clickTimerRef.current = window.setTimeout(() => {
        clickTimerRef.current = null;
        onScrollTop();
      }, 220);
    },
    [onScrollTop, onRename],
  );

  const handleTitleDoubleClick = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      if (!onRename) return;
      event.preventDefault();
      event.stopPropagation();
      if (clickTimerRef.current !== null) {
        window.clearTimeout(clickTimerRef.current);
        clickTimerRef.current = null;
      }
      onRename();
    },
    [onRename],
  );

  const handleRenameClick = useCallback(() => {
    if (clickTimerRef.current !== null) {
      window.clearTimeout(clickTimerRef.current);
      clickTimerRef.current = null;
    }
    onRename?.();
  }, [onRename]);

  const toggleNode = useCallback((key: string, currentExpanded: boolean) => {
    setManualExpanded((prev) => ({ ...prev, [key]: !currentExpanded }));
  }, []);

  const clampedProgress = Math.min(100, Math.max(0, Math.round(progress)));

  const renderNodes = (nodes: readonly TocTreeNode[]): React.ReactNode =>
    nodes.map((node) => {
      const hasChildren = node.children.length > 0;
      const isActive = node.index === activeHeadingIndex;
      const autoExpanded = activeAncestorSet.has(node.key);
      const isOpen =
        hasChildren &&
        (manualExpanded[node.key] !== undefined ? manualExpanded[node.key] : autoExpanded);

      return (
        <div key={node.key} className={`ce-tree-group${isOpen ? " is-open" : ""}`}>
          <div
            className="ce-tree-row"
            style={{ "--ce-depth": String(node.depth) } as React.CSSProperties}
          >
            <button
              type="button"
              className={`ce-tree-link${isActive ? " is-active" : ""}`}
              title={node.heading.text}
              aria-current={isActive ? "location" : undefined}
              onClick={() => onSelectHeading(node.heading, node.index)}
            >
              {node.depth > 0 && (
                <span className="ce-tree-branch" aria-hidden="true">
                  └
                </span>
              )}
              <span className="ce-tree-text">{node.heading.text}</span>
            </button>
            {hasChildren && (
              <button
                type="button"
                className="ce-tree-toggle"
                aria-expanded={isOpen}
                aria-label={
                  isOpen ? `折叠「${node.heading.text}」` : `展开「${node.heading.text}」`
                }
                onClick={() => toggleNode(node.key, isOpen)}
              >
                <ChevronRight size={13} aria-hidden="true" />
              </button>
            )}
          </div>
          {hasChildren && (
            <div className="ce-tree-children">
              <div className="ce-tree-children-inner">{renderNodes(node.children)}</div>
            </div>
          )}
        </div>
      );
    });

  return (
    <aside
      className={className ? `ce-rail ${className}` : "ce-rail"}
      aria-labelledby={titleId}
      data-testid="article-rail"
    >
      <div className="ce-rail-title-row">
        <button
          id={titleId}
          type="button"
          className="ce-rail-title"
          title={`${title}（点击返回顶部，双击重命名）`}
          onClick={handleTitleClick}
          onDoubleClick={handleTitleDoubleClick}
        >
          {title}
        </button>
        {onRename && (
          <button
            type="button"
            className="ce-rail-rename"
            aria-label="重命名笔记"
            title="重命名笔记"
            onClick={handleRenameClick}
          >
            <Pencil size={14} aria-hidden="true" />
          </button>
        )}
      </div>

      {headings.length > 0 && (
        <>
          <div id={navLabelId} className="ce-rail-label">
            目录
          </div>
          <nav className="ce-rail-tree" aria-labelledby={navLabelId}>
            {renderNodes(tree)}
          </nav>
        </>
      )}

      <div className="ce-rail-footer">
        <div className="ce-progress-row">
          <progress
            className="ce-progress"
            max={100}
            value={clampedProgress}
            aria-label="阅读进度"
          />
          <span className="ce-progress-value" aria-hidden="true">
            {clampedProgress}%
          </span>
        </div>
      </div>

      {honeycombSlot ? <div className="ce-tab-overview-slot">{honeycombSlot}</div> : null}

      {(localMapSlot || metadataSlot) && (
        <div className="ce-rail-lower">
          {localMapSlot ? <div className="ce-map-slot">{localMapSlot}</div> : null}
          {metadataSlot ? <div className="ce-metadata-slot">{metadataSlot}</div> : null}
        </div>
      )}
    </aside>
  );
});
