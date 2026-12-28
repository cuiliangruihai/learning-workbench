import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import {
  computeStrokeBBox,
  createEmptyInkDocument,
  exportInkDocumentToPng,
  exportStrokesToOcrPng,
  type InkStroke,
} from '@workbench/ink-kit';
import {
  nextContinuousAngle,
  sectorIndexFromDelta,
} from '@workbench/ink-kit/radial';
import {
  DEFAULT_CONFIG,
  normalizeQuickInkConfig,
  resizeRadialSlots,
} from '../actions';
import { App } from '../App';
import { nativeBridge } from '../nativeBridge';

function installCanvasMocks() {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => {
    const noop = () => {};
    return {
      globalAlpha: 1,
      lineWidth: 1,
      fillStyle: '#000',
      strokeStyle: '#000',
      setTransform: noop,
      clearRect: noop,
      fillRect: noop,
      strokeRect: noop,
      beginPath: noop,
      moveTo: noop,
      lineTo: noop,
      arc: noop,
      closePath: noop,
      fill: noop,
      stroke: noop,
      setLineDash: noop,
    } as unknown as CanvasRenderingContext2D;
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB',
  );
}

function sampleStroke(): InkStroke {
  const pts = [20, 30, 0.5, 140, 80, 0.7];
  return {
    id: 's1',
    tool: 'pen',
    color: 'ink',
    width: 3,
    points: pts,
    bbox: computeStrokeBBox(pts, 3),
    createdAt: Date.now(),
  };
}

function dispatchPen(
  target: HTMLElement,
  type: 'pointerdown' | 'pointermove' | 'pointerup',
  clientX: number,
  clientY: number,
  pressure: number,
) {
  const ev = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX,
    clientY,
    button: 0,
    buttons: type === 'pointerup' ? 0 : 1,
  });
  Object.defineProperties(ev, {
    pointerId: { value: 1 },
    pointerType: { value: 'pen' },
    pressure: { value: pressure },
    isPrimary: { value: true },
  });
  act(() => {
    target.dispatchEvent(ev);
  });
}

describe('ink-kit radial math & PNG export', () => {
  beforeEach(() => {
    installCanvasMocks();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('maps pointer delta to sectors for 4, 6, and 8 slots with deadzone', () => {
    expect(sectorIndexFromDelta(0, 0, 8, 24)).toBeNull();
    expect(sectorIndexFromDelta(0, -60, 8, 24)).toBe(0);
    expect(sectorIndexFromDelta(60, 0, 8, 24)).toBe(2);
    expect(sectorIndexFromDelta(0, 60, 8, 24)).toBe(4);
    expect(sectorIndexFromDelta(-60, 0, 8, 24)).toBe(6);

    expect(sectorIndexFromDelta(0, -50, 4, 20)).toBe(0);
    expect(sectorIndexFromDelta(50, 0, 4, 20)).toBe(1);
    expect(sectorIndexFromDelta(0, 50, 4, 20)).toBe(2);
    expect(sectorIndexFromDelta(-50, 0, 4, 20)).toBe(3);

    expect(sectorIndexFromDelta(0, -50, 6, 20)).toBe(0);
    expect(sectorIndexFromDelta(0, 50, 6, 20)).toBe(3);
  });

  it('takes shortest angular arc across 0/360 boundary', () => {
    expect(nextContinuousAngle(315, 0)).toBe(360);
    expect(nextContinuousAngle(0, 315)).toBe(-45);
  });

  it('exports cropped PNG and OCR PNG only when strokes exist', () => {
    const empty = createEmptyInkDocument('dot', { width: 800, height: 500 });
    expect(exportInkDocumentToPng(empty, { theme: 'light' })).toBeNull();
    expect(exportStrokesToOcrPng([])).toBeNull();

    empty.pages[0].strokes.push(sampleStroke());
    const png = exportInkDocumentToPng(empty, {
      theme: 'light',
      background: 'transparent',
      padding: 20,
      scale: 2,
    });
    expect(png).not.toBeNull();
    expect(png?.base64).toBe('iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB');
    expect((png?.width ?? 0) > 100).toBe(true);

    const ocr = exportStrokesToOcrPng(empty.pages[0].strokes);
    expect(ocr?.base64).toBe('iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB');
  });
});

describe('QuickInk config & customizable radial ring', () => {
  beforeEach(() => {
    window.localStorage.clear();
    installCanvasMocks();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('normalizes and resizes radial slot configs safely', () => {
    const resized4 = resizeRadialSlots(
      ['copy-image-clear-hide', 'save-png'],
      4,
    );
    expect(resized4).toHaveLength(4);
    expect(resized4[0]).toBe('copy-image-clear-hide');
    expect(resized4[1]).toBe('save-png');

    const normalized = normalizeQuickInkConfig({
      radialSlotCount: 6,
      radialSlots: ['copy-image-hide', 'invalid-id' as never, 'ocr-copy'],
      copyBackground: 'paper',
      tabletRotation: 90,
    });
    expect(normalized.radialSlotCount).toBe(6);
    expect(normalized.radialSlots).toHaveLength(6);
    expect(normalized.radialSlots[0]).toBe('copy-image-hide');
    expect(normalized.radialSlots[1]).toBe('ocr-copy');
    expect(normalized.copyBackground).toBe('paper');
    expect(normalized.tabletRotation).toBe(90);
    expect(normalized.hotkey.label).toBe(DEFAULT_CONFIG.hotkey.label);
  });

  it('lets the user customize radial slots and triggers clipboard copy via radial menu', async () => {
    const copySpy = vi
      .spyOn(nativeBridge, 'copyPng')
      .mockResolvedValue(undefined);
    render(<App />);

    // Customize slot 1 via settings modal
    fireEvent.click(screen.getByRole('button', { name: '设置' }));
    const slot1 = screen.getByTestId('radial-editor-slot-1');
    fireEvent.click(slot1);
    fireEvent.click(screen.getByTestId('action-chip-copy-image-clear-hide'));
    fireEvent.click(screen.getByRole('button', { name: '关闭设置' }));

    // Draw a stroke on the canvas
    const stage = screen.getByTestId('quick-ink-stage');
    const surface = stage.querySelector(
      '[data-testid="ink-surface"]',
    ) as HTMLElement;
    expect(surface).toBeTruthy();

    dispatchPen(surface, 'pointerdown', 40, 40, 0.6);
    dispatchPen(surface, 'pointermove', 160, 110, 0.7);
    dispatchPen(surface, 'pointerup', 160, 110, 0);

    // Open pinned radial ring via quick Tab tap
    fireEvent.keyDown(window, { key: 'Tab' });
    fireEvent.keyUp(window, { key: 'Tab' });

    const radial = await screen.findByTestId('quick-ink-radial-menu');
    const customSlotBtn = radial.querySelector(
      '[data-radial-action="copy-image-clear-hide"]',
    );
    expect(customSlotBtn).toBeTruthy();

    fireEvent.click(customSlotBtn!);
    await waitFor(() => expect(copySpy).toHaveBeenCalledTimes(1));
    expect(copySpy).toHaveBeenCalledWith('iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB');
  });
});
