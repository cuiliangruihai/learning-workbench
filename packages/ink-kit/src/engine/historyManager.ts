import type { InkImageItem, InkStroke, InkTextItem } from './types';

export type PageCommand =
  | { type: 'add'; stroke: InkStroke }
  | { type: 'add-text'; text: InkTextItem }
  | { type: 'add-image'; image: InkImageItem }
  | {
      type: 'replace';
      before: InkStroke[];
      after: InkStroke[];
      beforeTexts?: InkTextItem[];
      afterTexts?: InkTextItem[];
      beforeImages?: InkImageItem[];
      afterImages?: InkImageItem[];
    };

export interface PageHistory {
  undo: PageCommand[];
  redo: PageCommand[];
}

export const DEFAULT_HISTORY_LIMIT = 120;

/**
 * Isolated per-page undo/redo command stack with configurable maximum depth.
 */
export class HistoryManager {
  private readonly limit: number;
  private readonly byPage = new Map<string, PageHistory>();

  constructor(limit = DEFAULT_HISTORY_LIMIT) {
    this.limit = Number.isFinite(limit)
      ? Math.max(1, Math.floor(limit))
      : DEFAULT_HISTORY_LIMIT;
  }

  getLimit(): number {
    return this.limit;
  }

  private ensure(pageId: string): PageHistory {
    let hist = this.byPage.get(pageId);
    if (!hist) {
      hist = { undo: [], redo: [] };
      this.byPage.set(pageId, hist);
    }
    return hist;
  }

  push(pageId: string, cmd: PageCommand): void {
    const hist = this.ensure(pageId);
    hist.undo.push(cmd);
    if (hist.undo.length > this.limit) hist.undo.shift();
    hist.redo = [];
  }

  undo(pageId: string): PageCommand | null {
    const hist = this.byPage.get(pageId);
    if (!hist) return null;
    const cmd = hist.undo.pop();
    if (!cmd) return null;
    hist.redo.push(cmd);
    return cmd;
  }

  redo(pageId: string): PageCommand | null {
    const hist = this.byPage.get(pageId);
    if (!hist) return null;
    const cmd = hist.redo.pop();
    if (!cmd) return null;
    hist.undo.push(cmd);
    return cmd;
  }

  canUndo(pageId: string): boolean {
    const hist = this.byPage.get(pageId);
    return Boolean(hist && hist.undo.length > 0);
  }

  canRedo(pageId: string): boolean {
    const hist = this.byPage.get(pageId);
    return Boolean(hist && hist.redo.length > 0);
  }

  getDepth(pageId: string): { undo: number; redo: number } {
    const hist = this.byPage.get(pageId);
    return {
      undo: hist ? hist.undo.length : 0,
      redo: hist ? hist.redo.length : 0,
    };
  }

  clearPage(pageId: string): void {
    this.byPage.delete(pageId);
  }

  clear(): void {
    this.byPage.clear();
  }
}
