import {
  bboxIntersects,
  computeSelectionBounds,
  createInkId,
  findStrokesHit,
  findStrokesInRect,
  normalizeRect,
  pointInRect,
  scaleStroke,
  translateStroke,
  type InkRect,
} from './geometry';
import type { PageCommand } from './historyManager';
import { scaleImageItem, translateImageItem } from './image';
import type { StrokeSpatialIndex } from './spatialIndex';
import { scaleTextItem, translateTextItem } from './text';
import type {
  InkColorRole,
  InkEngineState,
  InkImageItem,
  InkPage,
  InkStroke,
  InkTextItem,
} from './types';

export const SELECTION_HIT_PAD_PX = 8;
export const SELECTION_BOX_PAD_PX = 6;
export const CORNER_HIT_RADIUS_PX = 14;
export const MIN_SELECTION_SCALE = 0.2;
export const MAX_SELECTION_SCALE = 6;
export const TAP_SELECT_MAX_PX = 4;
export const MOVE_COMMIT_EPSILON = 0.2;

export interface MovingSelectionSnapshot {
  movingStrokes: InkStroke[];
  movingTexts: InkTextItem[];
  movingImages: InkImageItem[];
  beforeStrokes: InkStroke[];
  beforeTexts: InkTextItem[];
  beforeImages: InkImageItem[];
}

/**
 * Manages the active page selection (strokes, text blocks, and images),
 * computing combined bounds and applying undoable batch mutations.
 */
export class SelectionState {
  strokeIds = new Set<string>();
  textIds = new Set<string>();
  imageIds = new Set<string>();
  bounds: InkRect | null = null;

  get count(): number {
    return this.strokeIds.size + this.textIds.size + this.imageIds.size;
  }

  get isEmpty(): boolean {
    return this.count === 0;
  }

  getStrokeIds(): string[] {
    return Array.from(this.strokeIds);
  }

  clear(): void {
    this.strokeIds.clear();
    this.textIds.clear();
    this.imageIds.clear();
    this.bounds = null;
  }

  selectSingleText(item: InkTextItem): void {
    this.strokeIds.clear();
    this.imageIds.clear();
    this.textIds = new Set([item.id]);
    this.bounds = item.bbox.slice() as InkRect;
  }

  selectSingleImage(item: InkImageItem): void {
    this.strokeIds.clear();
    this.textIds.clear();
    this.imageIds = new Set([item.id]);
    this.bounds = item.bbox.slice() as InkRect;
  }

  computeBounds(page: InkPage): InkRect | null {
    const strokeBounds =
      this.strokeIds.size > 0
        ? computeSelectionBounds(page.strokes, this.strokeIds)
        : null;
    let minX = strokeBounds ? strokeBounds[0] : Infinity;
    let minY = strokeBounds ? strokeBounds[1] : Infinity;
    let maxX = strokeBounds ? strokeBounds[2] : -Infinity;
    let maxY = strokeBounds ? strokeBounds[3] : -Infinity;
    for (const item of page.texts ?? []) {
      if (!this.textIds.has(item.id)) continue;
      if (item.bbox[0] < minX) minX = item.bbox[0];
      if (item.bbox[1] < minY) minY = item.bbox[1];
      if (item.bbox[2] > maxX) maxX = item.bbox[2];
      if (item.bbox[3] > maxY) maxY = item.bbox[3];
    }
    for (const item of page.images ?? []) {
      if (!this.imageIds.has(item.id)) continue;
      if (item.bbox[0] < minX) minX = item.bbox[0];
      if (item.bbox[1] < minY) minY = item.bbox[1];
      if (item.bbox[2] > maxX) maxX = item.bbox[2];
      if (item.bbox[3] > maxY) maxY = item.bbox[3];
    }
    return Number.isFinite(minX) && Number.isFinite(minY)
      ? [minX, minY, maxX, maxY]
      : null;
  }

  prune(page: InkPage): void {
    if (this.isEmpty) return;
    const present = new Set(page.strokes.map((s) => s.id));
    for (const id of this.strokeIds) {
      if (!present.has(id)) this.strokeIds.delete(id);
    }
    const presentTexts = new Set((page.texts ?? []).map((t) => t.id));
    for (const id of this.textIds) {
      if (!presentTexts.has(id)) this.textIds.delete(id);
    }
    const presentImages = new Set((page.images ?? []).map((img) => img.id));
    for (const id of this.imageIds) {
      if (!presentImages.has(id)) this.imageIds.delete(id);
    }
    this.bounds = this.isEmpty ? null : this.computeBounds(page);
  }

  toScreenRect(
    panX: number,
    panY: number,
    effectiveZoom: number,
    isDragging: boolean,
  ): InkEngineState['selectionScreenRect'] {
    if (!this.bounds || this.isEmpty || isDragging) return null;
    return {
      x: (this.bounds[0] - panX) * effectiveZoom,
      y: (this.bounds[1] - panY) * effectiveZoom,
      width: (this.bounds[2] - this.bounds[0]) * effectiveZoom,
      height: (this.bounds[3] - this.bounds[1]) * effectiveZoom,
    };
  }

  gatherMovingItems(page: InkPage): MovingSelectionSnapshot | null {
    const movingStrokes = page.strokes.filter((s) => this.strokeIds.has(s.id));
    const beforeTexts = page.texts ? page.texts.slice() : [];
    const movingTexts = beforeTexts.filter((t) => this.textIds.has(t.id));
    const beforeImages = page.images ? page.images.slice() : [];
    const movingImages = beforeImages.filter((img) =>
      this.imageIds.has(img.id),
    );
    if (
      movingStrokes.length === 0 &&
      movingTexts.length === 0 &&
      movingImages.length === 0
    ) {
      return null;
    }
    return {
      movingStrokes,
      movingTexts,
      movingImages,
      beforeStrokes: page.strokes.slice(),
      beforeTexts,
      beforeImages,
    };
  }

  selectByTapOrMarquee(
    page: InkPage,
    startX: number,
    startY: number,
    curX: number,
    curY: number,
    effectiveZoom: number,
    spatialIndex?: StrokeSpatialIndex | null,
  ): void {
    const texts = page.texts ?? [];
    const images = page.images ?? [];
    const dist = Math.hypot(curX - startX, curY - startY);
    const tapThreshold = TAP_SELECT_MAX_PX / Math.max(0.25, effectiveZoom);
    let strokeHits: InkStroke[] = [];
    let textHits: InkTextItem[] = [];
    let imageHits: InkImageItem[] = [];

    if (dist < tapThreshold) {
      const radius = 6 / Math.max(0.25, effectiveZoom);
      const capsule = { ax: curX, ay: curY, bx: curX, by: curY, radius };
      const hit = spatialIndex
        ? spatialIndex.findHits(capsule)
        : findStrokesHit(page.strokes, capsule);
      if (hit.length > 0) {
        strokeHits = [hit[hit.length - 1]];
      } else {
        for (let i = texts.length - 1; i >= 0; i--) {
          if (pointInRect(curX, curY, texts[i].bbox, 4)) {
            textHits = [texts[i]];
            break;
          }
        }
        if (textHits.length === 0) {
          for (let i = images.length - 1; i >= 0; i--) {
            if (pointInRect(curX, curY, images[i].bbox, 4)) {
              imageHits = [images[i]];
              break;
            }
          }
        }
      }
    } else {
      const rect = normalizeRect(startX, startY, curX, curY);
      strokeHits = spatialIndex
        ? spatialIndex.findInRect(rect)
        : findStrokesInRect(page.strokes, rect);
      textHits = texts.filter((t) => bboxIntersects(t.bbox, rect));
      imageHits = images.filter((img) => bboxIntersects(img.bbox, rect));
    }

    this.strokeIds = new Set(strokeHits.map((s) => s.id));
    this.textIds = new Set(textHits.map((t) => t.id));
    this.imageIds = new Set(imageHits.map((img) => img.id));
    this.bounds =
      strokeHits.length > 0 || textHits.length > 0 || imageHits.length > 0
        ? this.computeBounds(page)
        : null;
  }

  deleteSelected(page: InkPage): {
    removed: number;
    command: PageCommand | null;
  } {
    if (this.isEmpty) return { removed: 0, command: null };
    const strokeIds = new Set(this.strokeIds);
    const textIds = new Set(this.textIds);
    const imageIds = new Set(this.imageIds);
    this.clear();

    const before = page.strokes.slice();
    const after =
      strokeIds.size > 0 ? before.filter((s) => !strokeIds.has(s.id)) : before;
    const beforeTexts = page.texts ? page.texts.slice() : [];
    const afterTexts =
      textIds.size > 0
        ? beforeTexts.filter((t) => !textIds.has(t.id))
        : beforeTexts;
    const beforeImages = page.images ? page.images.slice() : [];
    const afterImages =
      imageIds.size > 0
        ? beforeImages.filter((img) => !imageIds.has(img.id))
        : beforeImages;

    const removed =
      before.length -
      after.length +
      (beforeTexts.length - afterTexts.length) +
      (beforeImages.length - afterImages.length);
    if (removed === 0) return { removed: 0, command: null };

    page.strokes = after;
    if (textIds.size > 0) page.texts = afterTexts;
    if (imageIds.size > 0) page.images = afterImages;

    return {
      removed,
      command: {
        type: 'replace',
        before,
        after,
        ...(textIds.size > 0 ? { beforeTexts, afterTexts } : {}),
        ...(imageIds.size > 0 ? { beforeImages, afterImages } : {}),
      },
    };
  }

  scaleSelected(
    page: InkPage,
    factor: number,
    clampScale: (
      bounds: InkRect,
      anchorX: number,
      anchorY: number,
      desired: number,
    ) => number,
    measureCtx: CanvasRenderingContext2D | null,
  ): { changed: boolean; command: PageCommand | null } {
    if (
      !Number.isFinite(factor) ||
      factor <= 0 ||
      Math.abs(factor - 1) < 1e-4 ||
      this.isEmpty
    ) {
      return { changed: false, command: null };
    }
    const bounds = this.bounds ?? this.computeBounds(page);
    if (!bounds) return { changed: false, command: null };
    const anchorX = (bounds[0] + bounds[2]) * 0.5;
    const anchorY = (bounds[1] + bounds[3]) * 0.5;
    const effScale = clampScale(bounds, anchorX, anchorY, factor);
    if (Math.abs(effScale - 1) < 0.005) {
      return { changed: false, command: null };
    }
    const command = this.applyResize(
      page,
      anchorX,
      anchorY,
      effScale,
      page.strokes.slice(),
      page.texts ? page.texts.slice() : [],
      page.images ? page.images.slice() : [],
      measureCtx,
    );
    return { changed: true, command };
  }

  recolorSelected(
    page: InkPage,
    color: InkColorRole,
  ): { changed: number; command: PageCommand | null } {
    if (this.strokeIds.size === 0 && this.textIds.size === 0) {
      return { changed: 0, command: null };
    }
    const before = page.strokes.slice();
    const beforeTexts = page.texts ? page.texts.slice() : [];
    let changed = 0;
    const after = before.map((stroke) => {
      if (!this.strokeIds.has(stroke.id) || stroke.color === color) {
        return stroke;
      }
      changed++;
      return { ...stroke, color };
    });
    const textColor: InkColorRole = color === 'highlight' ? 'ink' : color;
    const afterTexts = beforeTexts.map((item) => {
      if (!this.textIds.has(item.id) || item.color === textColor) {
        return item;
      }
      changed++;
      return { ...item, color: textColor };
    });
    if (changed === 0) return { changed: 0, command: null };

    page.strokes = after;
    if (beforeTexts.length > 0) page.texts = afterTexts;
    return {
      changed,
      command: {
        type: 'replace',
        before,
        after,
        ...(beforeTexts.length > 0 ? { beforeTexts, afterTexts } : {}),
      },
    };
  }

  duplicateSelected(
    page: InkPage,
    clampDelta: (
      bounds: InkRect,
      dx: number,
      dy: number,
    ) => { dx: number; dy: number },
  ): { count: number; command: PageCommand | null } {
    if (this.isEmpty) return { count: 0, command: null };
    const bounds = this.bounds ?? this.computeBounds(page);
    if (!bounds) return { count: 0, command: null };
    const offset = clampDelta(bounds, 24, 24);
    const dx = offset.dx !== 0 || offset.dy !== 0 ? offset.dx : -24;
    const dy = offset.dx !== 0 || offset.dy !== 0 ? offset.dy : -24;
    const safeOffset = clampDelta(bounds, dx, dy);

    const before = page.strokes.slice();
    const beforeTexts = page.texts ? page.texts.slice() : [];
    const beforeImages = page.images ? page.images.slice() : [];
    const newStrokeIds = new Set<string>();
    const newTextIds = new Set<string>();
    const newImageIds = new Set<string>();

    const clonedStrokes: InkStroke[] = [];
    for (const stroke of before) {
      if (!this.strokeIds.has(stroke.id)) continue;
      const moved = translateStroke(stroke, safeOffset.dx, safeOffset.dy);
      const copy: InkStroke = {
        ...moved,
        id: createInkId('s'),
        points: moved.points.slice(),
        bbox: moved.bbox.slice() as InkRect,
        createdAt: Date.now(),
      };
      newStrokeIds.add(copy.id);
      clonedStrokes.push(copy);
    }

    const clonedTexts: InkTextItem[] = [];
    for (const item of beforeTexts) {
      if (!this.textIds.has(item.id)) continue;
      const moved = translateTextItem(item, safeOffset.dx, safeOffset.dy);
      const copy: InkTextItem = {
        ...moved,
        id: createInkId('t'),
        bbox: moved.bbox.slice() as InkRect,
        createdAt: Date.now(),
      };
      newTextIds.add(copy.id);
      clonedTexts.push(copy);
    }

    const clonedImages: InkImageItem[] = [];
    for (const item of beforeImages) {
      if (!this.imageIds.has(item.id)) continue;
      const moved = translateImageItem(item, safeOffset.dx, safeOffset.dy);
      const copy: InkImageItem = {
        ...moved,
        id: createInkId('img'),
        bbox: moved.bbox.slice() as InkRect,
        createdAt: Date.now(),
      };
      newImageIds.add(copy.id);
      clonedImages.push(copy);
    }

    const count =
      clonedStrokes.length + clonedTexts.length + clonedImages.length;
    if (count === 0) return { count: 0, command: null };

    const after = [...before, ...clonedStrokes];
    const afterTexts = [...beforeTexts, ...clonedTexts];
    const afterImages = [...beforeImages, ...clonedImages];
    page.strokes = after;
    if (clonedTexts.length > 0) page.texts = afterTexts;
    if (clonedImages.length > 0) page.images = afterImages;
    this.strokeIds = newStrokeIds;
    this.textIds = newTextIds;
    this.imageIds = newImageIds;
    this.bounds = this.computeBounds(page);

    return {
      count,
      command: {
        type: 'replace',
        before,
        after,
        ...(clonedTexts.length > 0 ? { beforeTexts, afterTexts } : {}),
        ...(clonedImages.length > 0 ? { beforeImages, afterImages } : {}),
      },
    };
  }

  applyMove(
    page: InkPage,
    dx: number,
    dy: number,
    beforeStrokes: InkStroke[],
    beforeTexts: InkTextItem[],
    beforeImages: InkImageItem[],
  ): PageCommand {
    const hasStrokeMove = this.strokeIds.size > 0;
    const hasTextMove = this.textIds.size > 0;
    const hasImageMove = this.imageIds.size > 0;
    const after = hasStrokeMove
      ? page.strokes.map((stroke) =>
          this.strokeIds.has(stroke.id)
            ? translateStroke(stroke, dx, dy)
            : stroke,
        )
      : beforeStrokes;
    const afterTexts = hasTextMove
      ? beforeTexts.map((item) =>
          this.textIds.has(item.id) ? translateTextItem(item, dx, dy) : item,
        )
      : beforeTexts;
    const afterImages = hasImageMove
      ? beforeImages.map((item) =>
          this.imageIds.has(item.id) ? translateImageItem(item, dx, dy) : item,
        )
      : beforeImages;

    page.strokes = after;
    if (hasTextMove) page.texts = afterTexts;
    if (hasImageMove) page.images = afterImages;
    this.bounds = this.computeBounds(page);

    return {
      type: 'replace',
      before: beforeStrokes,
      after,
      ...(hasTextMove ? { beforeTexts, afterTexts } : {}),
      ...(hasImageMove ? { beforeImages, afterImages } : {}),
    };
  }

  applyResize(
    page: InkPage,
    anchorX: number,
    anchorY: number,
    scale: number,
    beforeStrokes: InkStroke[],
    beforeTexts: InkTextItem[],
    beforeImages: InkImageItem[],
    measureCtx: CanvasRenderingContext2D | null,
  ): PageCommand {
    const hasStrokeResize = this.strokeIds.size > 0;
    const hasTextResize = this.textIds.size > 0;
    const hasImageResize = this.imageIds.size > 0;
    const after = hasStrokeResize
      ? beforeStrokes.map((stroke) =>
          this.strokeIds.has(stroke.id)
            ? scaleStroke(stroke, anchorX, anchorY, scale)
            : stroke,
        )
      : beforeStrokes;
    const afterTexts = hasTextResize
      ? beforeTexts.map((item) =>
          this.textIds.has(item.id)
            ? scaleTextItem(item, anchorX, anchorY, scale, measureCtx)
            : item,
        )
      : beforeTexts;
    const afterImages = hasImageResize
      ? beforeImages.map((item) =>
          this.imageIds.has(item.id)
            ? scaleImageItem(item, anchorX, anchorY, scale)
            : item,
        )
      : beforeImages;

    page.strokes = after;
    if (hasTextResize) page.texts = afterTexts;
    if (hasImageResize) page.images = afterImages;
    this.bounds = this.computeBounds(page);

    return {
      type: 'replace',
      before: beforeStrokes,
      after,
      ...(hasTextResize ? { beforeTexts, afterTexts } : {}),
      ...(hasImageResize ? { beforeImages, afterImages } : {}),
    };
  }
}
