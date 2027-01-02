import {
  bboxIntersects,
  hitTestStroke,
  splitStrokeByEraser,
  strokeIntersectsRect,
  type EraserCapsule,
  type InkRect,
} from './geometry';
import type { InkStroke } from './types';

export interface SpatialItem {
  id: string;
  bbox: readonly [number, number, number, number];
}

export const DEFAULT_SPATIAL_CELL_SIZE = 128;

const CELL_COORD_LIMIT = 0x0fffff; // ±1,048,575 cells (~±134M world px at 128px/cell)
const CELL_COORD_OFFSET = 0x100000;
const CELL_COORD_STRIDE = 0x200000;
const MAX_CELLS_PER_ITEM = 256;
const SEQ_STEP = 1024;

function clampCell(c: number): number {
  if (c < -CELL_COORD_LIMIT) return -CELL_COORD_LIMIT;
  if (c > CELL_COORD_LIMIT) return CELL_COORD_LIMIT;
  return c;
}

function packCellKey(cx: number, cy: number): number {
  return (
    (clampCell(cx) + CELL_COORD_OFFSET) * CELL_COORD_STRIDE +
    (clampCell(cy) + CELL_COORD_OFFSET)
  );
}

/**
 * 2D uniform spatial hash grid supporting O(1) incremental inserts/removals
 * and fast viewport / marquee / hit-test range queries while preserving
 * deterministic stacking order.
 */
export class SpatialIndex<T extends SpatialItem> {
  readonly cellSize: number;
  private readonly invCellSize: number;
  private readonly cells = new Map<number, Set<T>>();
  private readonly overflow = new Set<T>();
  private readonly items = new Map<string, T>();
  private readonly itemCells = new Map<string, number[]>();
  private readonly order = new Map<string, number>();
  private nextSeq = SEQ_STEP;

  constructor(cellSize = DEFAULT_SPATIAL_CELL_SIZE) {
    this.cellSize =
      Number.isFinite(cellSize) && cellSize >= 16
        ? cellSize
        : DEFAULT_SPATIAL_CELL_SIZE;
    this.invCellSize = 1 / this.cellSize;
  }

  get size(): number {
    return this.items.size;
  }

  clear(): void {
    this.cells.clear();
    this.overflow.clear();
    this.items.clear();
    this.itemCells.clear();
    this.order.clear();
    this.nextSeq = SEQ_STEP;
  }

  rebuild(items: readonly T[]): void {
    this.clear();
    for (let i = 0; i < items.length; i++) {
      this.insertWithSeq(items[i], (i + 1) * SEQ_STEP);
    }
    this.nextSeq = (items.length + 1) * SEQ_STEP;
  }

  insert(item: T): void {
    const seq = this.nextSeq;
    this.nextSeq += SEQ_STEP;
    this.insertWithSeq(item, seq);
  }

  protected insertWithSeq(item: T, seq: number): void {
    if (this.items.has(item.id)) {
      this.remove(item.id);
    }
    this.items.set(item.id, item);
    this.order.set(item.id, seq);

    const [minX, minY, maxX, maxY] = item.bbox;
    const cx0 = clampCell(Math.floor(minX * this.invCellSize));
    const cy0 = clampCell(Math.floor(minY * this.invCellSize));
    const cx1 = clampCell(Math.floor(maxX * this.invCellSize));
    const cy1 = clampCell(Math.floor(maxY * this.invCellSize));

    const span = (cx1 - cx0 + 1) * (cy1 - cy0 + 1);
    if (span > MAX_CELLS_PER_ITEM) {
      this.overflow.add(item);
      return;
    }

    const keys: number[] = [];
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cy = cy0; cy <= cy1; cy++) {
        const key = packCellKey(cx, cy);
        let bucket = this.cells.get(key);
        if (!bucket) {
          bucket = new Set<T>();
          this.cells.set(key, bucket);
        }
        bucket.add(item);
        keys.push(key);
      }
    }
    this.itemCells.set(item.id, keys);
  }

  remove(id: string): boolean {
    const existing = this.items.get(id);
    if (!existing) return false;
    this.items.delete(id);
    this.order.delete(id);
    const keys = this.itemCells.get(id);
    if (keys) {
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        const bucket = this.cells.get(key);
        if (!bucket) continue;
        bucket.delete(existing);
        if (bucket.size === 0) this.cells.delete(key);
      }
      this.itemCells.delete(id);
    } else {
      this.overflow.delete(existing);
    }
    return true;
  }

  protected getOrder(id: string): number {
    return this.order.get(id) ?? 0;
  }

  /**
   * Returns all items whose bbox intersects `rect`, sorted in original stacking order.
   */
  queryRect(rect: readonly [number, number, number, number]): T[] {
    const total = this.items.size;
    if (total === 0) return [];

    const [minX, minY, maxX, maxY] = rect;
    const cx0 = clampCell(Math.floor(minX * this.invCellSize));
    const cy0 = clampCell(Math.floor(minY * this.invCellSize));
    const cx1 = clampCell(Math.floor(maxX * this.invCellSize));
    const cy1 = clampCell(Math.floor(maxY * this.invCellSize));

    const cellCount = (cx1 - cx0 + 1) * (cy1 - cy0 + 1);
    const results: T[] = [];

    if (cellCount > total * 2) {
      // Query covers a huge region relative to item count: direct bbox scan avoids empty cells.
      for (const item of this.items.values()) {
        if (bboxIntersects(item.bbox, rect)) results.push(item);
      }
    } else if (cellCount === 1 && this.overflow.size === 0) {
      const bucket = this.cells.get(packCellKey(cx0, cy0));
      if (!bucket) return results;
      for (const item of bucket) {
        if (bboxIntersects(item.bbox, rect)) results.push(item);
      }
    } else {
      const seen = new Set<string>();
      for (let cx = cx0; cx <= cx1; cx++) {
        for (let cy = cy0; cy <= cy1; cy++) {
          const bucket = this.cells.get(packCellKey(cx, cy));
          if (!bucket) continue;
          for (const item of bucket) {
            if (seen.has(item.id)) continue;
            seen.add(item.id);
            if (bboxIntersects(item.bbox, rect)) results.push(item);
          }
        }
      }
      if (this.overflow.size > 0) {
        for (const item of this.overflow) {
          if (seen.has(item.id)) continue;
          seen.add(item.id);
          if (bboxIntersects(item.bbox, rect)) results.push(item);
        }
      }
    }

    if (results.length > 1) {
      const orderMap = this.order;
      results.sort(
        (a, b) => (orderMap.get(a.id) ?? 0) - (orderMap.get(b.id) ?? 0),
      );
    }
    return results;
  }

  queryPoint(x: number, y: number, radius = 0): T[] {
    const r = Math.max(0, radius);
    return this.queryRect([x - r, y - r, x + r, y + r]);
  }

  queryCapsule(capsule: EraserCapsule): T[] {
    const r = Math.max(0, capsule.radius);
    return this.queryRect([
      Math.min(capsule.ax, capsule.bx) - r,
      Math.min(capsule.ay, capsule.by) - r,
      Math.max(capsule.ax, capsule.bx) + r,
      Math.max(capsule.ay, capsule.by) + r,
    ]);
  }
}

/**
 * Stroke-specialized spatial index accelerating hit-testing, marquee selection,
 * viewport culling, and stroke/split eraser operations.
 */
export class StrokeSpatialIndex extends SpatialIndex<InkStroke> {
  findHits(capsule: EraserCapsule): InkStroke[] {
    const candidates = this.queryCapsule(capsule);
    if (candidates.length === 0) return [];
    const hits: InkStroke[] = [];
    for (let i = 0; i < candidates.length; i++) {
      const stroke = candidates[i];
      if (hitTestStroke(stroke, capsule)) hits.push(stroke);
    }
    return hits;
  }

  findInRect(rect: readonly [number, number, number, number]): InkStroke[] {
    const candidates = this.queryRect(rect);
    if (candidates.length === 0) return [];
    const hits: InkStroke[] = [];
    for (let i = 0; i < candidates.length; i++) {
      const stroke = candidates[i];
      if (strokeIntersectsRect(stroke, rect)) hits.push(stroke);
    }
    return hits;
  }

  /**
   * Erases or splits strokes intersecting `capsule` using spatial candidates only.
   * Returns the original `strokes` array reference unchanged when nothing is hit.
   */
  eraseSegment(
    strokes: InkStroke[],
    capsule: EraserCapsule,
    split: boolean,
  ): InkStroke[] {
    const candidates = this.queryCapsule(capsule);
    if (candidates.length === 0) return strokes;

    let replacements: Map<string, InkStroke[]> | undefined;
    for (let i = 0; i < candidates.length; i++) {
      const stroke = candidates[i];
      if (split) {
        const pieces = splitStrokeByEraser(stroke, capsule);
        if (pieces !== null) {
          replacements ??= new Map<string, InkStroke[]>();
          replacements.set(stroke.id, pieces);
        }
      } else if (hitTestStroke(stroke, capsule)) {
        replacements ??= new Map<string, InkStroke[]>();
        replacements.set(stroke.id, []);
      }
    }

    if (!replacements) return strokes;

    const next: InkStroke[] = [];
    let needsRebuild = false;
    for (let i = 0; i < strokes.length; i++) {
      const stroke = strokes[i];
      const pieces = replacements.get(stroke.id);
      if (pieces === undefined) {
        next.push(stroke);
        continue;
      }
      const baseSeq = this.getOrder(stroke.id);
      this.remove(stroke.id);
      if (pieces.length > 0) {
        const step = SEQ_STEP / (pieces.length + 2);
        if (step < 1e-4) needsRebuild = true;
        for (let p = 0; p < pieces.length; p++) {
          const piece = pieces[p];
          next.push(piece);
          if (!needsRebuild) {
            this.insertWithSeq(piece, baseSeq + (p + 1) * step);
          }
        }
      }
    }

    if (needsRebuild) {
      this.rebuild(next);
    }
    return next;
  }
}

export function queryItemsInRect<T extends SpatialItem>(
  items: readonly T[],
  rect: InkRect,
  index?: SpatialIndex<T> | null,
): T[] {
  if (index) return index.queryRect(rect);
  const out: T[] = [];
  for (let i = 0; i < items.length; i++) {
    if (bboxIntersects(items[i].bbox, rect)) out.push(items[i]);
  }
  return out;
}
