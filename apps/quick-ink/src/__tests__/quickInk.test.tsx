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
import { exportScreenCompositeToPng } from '../screenExport';

function installCanvasMocks() {
  const drawImageAlphas: number[] = [];
  const drawImageSpy = vi.fn(function (this: { globalAlpha: number }) {
    drawImageAlphas.push(this.globalAlpha);
  });
  const fillRectSpy = vi.fn();
  const clearRectSpy = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => {
    const noop = () => {};
    return {
      globalAlpha: 1,
      lineWidth: 1,
      fillStyle: '#000',
      strokeStyle: '#000',
      setTransform: noop,
      clearRect: clearRectSpy,
      fillRect: fillRectSpy,
      strokeRect: noop,
      drawImage: drawImageSpy,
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
  return { drawImageSpy, drawImageAlphas, fillRectSpy, clearRectSpy };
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

    // Null, primitive, and corrupt fields all fall back safely to defaults.
    expect(normalizeQuickInkConfig(null)).toEqual(DEFAULT_CONFIG);
    const sanitized = normalizeQuickInkConfig({
      theme: 'neon' as never,
      paper: 'hex' as never,
      stabilizer: 'extreme' as never,
      copyBackground: 'gradient' as never,
      radialSlotCount: 99 as never,
      radialSlots: 'not-an-array' as never,
      tabletRotation: 180 as never,
      hotkey: { keyCode: 1, modifiers: 2, label: '   ' },
      tabletAutoLock: false,
      tabletAspectLock: 1 as never,
      launchAtLogin: null as never,
    });
    expect(sanitized).toEqual(DEFAULT_CONFIG);
    expect(DEFAULT_CONFIG.hotkey.label).toBe('⌥ D');
    expect(DEFAULT_CONFIG.tabletAutoLock).toBe(true);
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

  it('refuses to copy an empty canvas, runs OCR copy after drawing, and closes radial menu on Escape', async () => {
    const copySpy = vi
      .spyOn(nativeBridge, 'copyPng')
      .mockResolvedValue(undefined);
    const ocrSpy = vi.spyOn(nativeBridge, 'runOcr').mockResolvedValue({
      text: '  极限定义  ',
      candidates: ['极限定义'],
      confidence: 0.98,
      latencyMs: 25,
    });
    const copyTextSpy = vi
      .spyOn(nativeBridge, 'copyText')
      .mockResolvedValue(undefined);

    render(<App />);

    // Cmd+C on empty canvas warns without invoking clipboard write
    fireEvent.keyDown(window, { key: 'c', metaKey: true });
    expect(await screen.findByText('画布为空')).toBeTruthy();
    expect(copySpy).not.toHaveBeenCalled();

    // Draw a stroke and trigger OCR via radial menu
    const stage = screen.getByTestId('quick-ink-stage');
    const surface = stage.querySelector(
      '[data-testid="ink-surface"]',
    ) as HTMLElement;
    dispatchPen(surface, 'pointerdown', 40, 40, 0.6);
    dispatchPen(surface, 'pointermove', 160, 110, 0.7);
    dispatchPen(surface, 'pointerup', 160, 110, 0);

    // Assign OCR action to slot 1 via settings, then trigger it from the radial menu
    fireEvent.click(screen.getByRole('button', { name: '设置' }));
    fireEvent.click(screen.getByTestId('radial-editor-slot-1'));
    fireEvent.click(screen.getByTestId('action-chip-ocr-copy-hide'));
    fireEvent.click(screen.getByRole('button', { name: '关闭设置' }));

    fireEvent.keyDown(window, { key: 'Tab' });
    fireEvent.keyUp(window, { key: 'Tab' });
    const radial = await screen.findByTestId('quick-ink-radial-menu');
    const ocrBtn = radial.querySelector('[data-radial-action="ocr-copy-hide"]');
    expect(ocrBtn).toBeTruthy();
    fireEvent.click(ocrBtn!);

    await waitFor(() => expect(ocrSpy).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(copyTextSpy).toHaveBeenCalledWith('极限定义'));
    expect(await screen.findByText('已复制：极限定义')).toBeTruthy();

    // Reopen radial menu and dismiss with Escape (must not hide window)
    const hideSpy = vi
      .spyOn(nativeBridge, 'hideWindow')
      .mockResolvedValue(undefined);
    fireEvent.keyDown(window, { key: 'Tab' });
    fireEvent.keyUp(window, { key: 'Tab' });
    expect(await screen.findByTestId('quick-ink-radial-menu')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() =>
      expect(screen.queryByTestId('quick-ink-radial-menu')).toBeNull(),
    );
    expect(hideSpy).not.toHaveBeenCalled();

    // Pressing Escape when radial menu is closed hides the window
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(hideSpy).toHaveBeenCalledTimes(1);
  });

  it('supports keyboard tool shortcuts, undo/redo, paper switching, clear, and save PNG', async () => {
    const saveSpy = vi
      .spyOn(nativeBridge, 'savePng')
      .mockResolvedValue({ path: 'QuickInk-test.png' });

    render(<App />);
    await act(async () => {});

    // Switch tools via keyboard shortcuts (1-4, e) and top-bar buttons
    for (const key of ['2', '3', '4', 'e', '1']) {
      fireEvent.keyDown(window, { key });
    }
    fireEvent.click(screen.getByRole('button', { name: '推演蓝' }));
    fireEvent.click(screen.getByRole('button', { name: '橡皮' }));
    fireEvent.click(screen.getByRole('button', { name: '墨黑' }));

    // Lock pill button and floating pin button are removed
    expect(screen.queryByText('已锁区')).toBeNull();
    expect(screen.queryByText(DEFAULT_CONFIG.hotkey.label)).toBeNull();
    expect(screen.queryByRole('button', { name: '保持窗口显示' })).toBeNull();

    // Cycle paper template via top-bar button (default is grid)
    fireEvent.click(
      screen.getByRole('button', { name: '切换纸面（当前：网格）' }),
    );
    expect(await screen.findByText('纸面：横线')).toBeTruthy();

    // Draw, undo, redo, save via settings/custom slot or clear via toolbar
    const stage = screen.getByTestId('quick-ink-stage');
    const surface = stage.querySelector(
      '[data-testid="ink-surface"]',
    ) as HTMLElement;
    dispatchPen(surface, 'pointerdown', 40, 40, 0.6);
    dispatchPen(surface, 'pointermove', 160, 110, 0.7);
    dispatchPen(surface, 'pointerup', 160, 110, 0);

    fireEvent.keyDown(window, { key: 'z', metaKey: true });
    fireEvent.keyDown(window, { key: 'z', metaKey: true, shiftKey: true });

    // Trigger save-png by assigning slot 1 and clicking it in radial menu
    fireEvent.click(screen.getByRole('button', { name: '设置' }));
    fireEvent.click(screen.getByTestId('radial-editor-slot-1'));
    fireEvent.click(screen.getByTestId('action-chip-save-png'));
    fireEvent.click(screen.getByRole('button', { name: '关闭设置' }));

    fireEvent.keyDown(window, { key: 'Tab' });
    fireEvent.keyUp(window, { key: 'Tab' });
    const radial = await screen.findByTestId('quick-ink-radial-menu');
    fireEvent.click(radial.querySelector('[data-radial-action="save-png"]')!);
    await waitFor(() => expect(saveSpy).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('已下载 PNG')).toBeTruthy();

    // Clear canvas via toolbar button
    fireEvent.click(screen.getByRole('button', { name: /清空画布/ }));
    const copySpy = vi
      .spyOn(nativeBridge, 'copyPng')
      .mockResolvedValue(undefined);
    fireEvent.keyDown(window, { key: 'c', metaKey: true });
    expect(await screen.findByText('画布为空')).toBeTruthy();
    expect(copySpy).not.toHaveBeenCalled();
  });
});

describe('QuickInk screen annotation & underlay fading', () => {
  let canvasMocks: ReturnType<typeof installCanvasMocks>;

  beforeEach(() => {
    window.localStorage.clear();
    canvasMocks = installCanvasMocks();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('composites screenshot underlay at requested opacity and skips when opacity is zero', async () => {
    const doc = createEmptyInkDocument('dot', { width: 1200, height: 800 });
    doc.pages[0].strokes.push(sampleStroke());
    const capture = {
      dataUrl: 'data:image/png;base64,SCREEN',
      width: 1200,
      height: 800,
      pixelWidth: 2400,
      pixelHeight: 1600,
    };
    const mockImg = {
      complete: true,
      naturalWidth: 2400,
      src: capture.dataUrl,
      currentSrc: capture.dataUrl,
    } as unknown as HTMLImageElement;

    expect(
      await exportScreenCompositeToPng(doc, {
        theme: 'light',
        background: 'transparent',
        capture,
        opacity: 0,
        image: mockImg,
      }),
    ).toBeNull();

    const paperRes = await exportScreenCompositeToPng(doc, {
      theme: 'light',
      background: 'paper',
      capture,
      opacity: 0.35,
      image: mockImg,
    });
    expect(paperRes).not.toBeNull();
    expect(paperRes?.width).toBe(2400);
    expect(paperRes?.height).toBe(1600);
    expect(canvasMocks.fillRectSpy).toHaveBeenCalledTimes(1);
    expect(canvasMocks.drawImageSpy).toHaveBeenCalledTimes(1);
    expect(canvasMocks.drawImageAlphas[0]).toBeCloseTo(0.35);

    canvasMocks.drawImageSpy.mockClear();
    canvasMocks.drawImageAlphas.length = 0;
    canvasMocks.clearRectSpy.mockClear();
    const transRes = await exportScreenCompositeToPng(doc, {
      theme: 'light',
      background: 'transparent',
      capture,
      opacity: 0.8,
      image: mockImg,
    });
    expect(transRes).not.toBeNull();
    expect(canvasMocks.clearRectSpy).toHaveBeenCalledTimes(1);
    expect(canvasMocks.drawImageSpy).toHaveBeenCalledTimes(1);
    expect(canvasMocks.drawImageAlphas[0]).toBeCloseTo(0.8);
  });

  it('captures screen, switches between semi-transparent and opaque underlay, exports by visibility, and exits on Escape or close', async () => {
    const captureData = {
      dataUrl: 'data:image/png;base64,SCREEN_DATA',
      width: 1440,
      height: 900,
      pixelWidth: 2880,
      pixelHeight: 1800,
    };
    const captureSpy = vi
      .spyOn(nativeBridge, 'captureScreen')
      .mockResolvedValue(captureData);
    const exitSpy = vi
      .spyOn(nativeBridge, 'exitScreenMode')
      .mockResolvedValue(undefined);
    const hideSpy = vi
      .spyOn(nativeBridge, 'hideWindow')
      .mockResolvedValue(undefined);
    const copySpy = vi
      .spyOn(nativeBridge, 'copyPng')
      .mockResolvedValue(undefined);

    render(<App />);

    // Enter screen annotation mode
    fireEvent.click(screen.getByRole('button', { name: '屏幕批注' }));
    await waitFor(() => expect(captureSpy).toHaveBeenCalledTimes(1));

    const stage = screen.getByTestId('quick-ink-stage');
    const surface = stage.querySelector(
      '[data-testid="ink-surface"]',
    ) as HTMLElement;
    const underlay = (await screen.findByTestId(
      'quick-ink-screen-underlay',
    )) as HTMLImageElement;
    expect(underlay.dataset.visible).toBe('true');
    expect(underlay.style.opacity).toBe('0.4');
    expect(screen.queryByLabelText('截图透明度')).toBeNull();
    const semiBtn = screen.getByRole('button', { name: '半透明' });
    const opaqueBtn = screen.getByRole('button', { name: '不透明' });
    expect(semiBtn.getAttribute('aria-pressed')).toBe('true');
    expect(opaqueBtn.getAttribute('aria-pressed')).toBe('false');
    expect(
      screen
        .getByTestId('quick-ink-screen-underlay')
        .closest('.qi-shell')
        ?.getAttribute('data-screen-mode'),
    ).toBe('true');

    // Mark the underlay image as loaded so composite export uses it synchronously
    Object.defineProperties(underlay, {
      complete: { value: true, configurable: true },
      naturalWidth: { value: 2880, configurable: true },
      currentSrc: { value: captureData.dataUrl, configurable: true },
    });

    // Clear button starts disabled because screen annotation gets a clean stroke layer
    expect(
      (screen.getByRole('button', { name: '清空画布' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    // Switch quickly to opaque canvas (hides screenshot behind solid paper) via button
    fireEvent.click(opaqueBtn);
    expect(underlay.dataset.visible).toBe('false');
    expect(underlay.style.opacity).toBe('0');
    expect(opaqueBtn.getAttribute('aria-pressed')).toBe('true');
    expect(semiBtn.getAttribute('aria-pressed')).toBe('false');

    // Draw an annotation stroke and copy while opaque -> strokes-only export (no drawImage)
    dispatchPen(surface, 'pointerdown', 80, 90, 0.6);
    dispatchPen(surface, 'pointermove', 220, 150, 0.7);
    dispatchPen(surface, 'pointerup', 220, 150, 0);

    canvasMocks.drawImageSpy.mockClear();
    canvasMocks.drawImageAlphas.length = 0;
    fireEvent.keyDown(window, { key: 'c', metaKey: true });
    await waitFor(() => expect(copySpy).toHaveBeenCalledTimes(1));
    expect(canvasMocks.drawImageSpy).not.toHaveBeenCalled();

    // Toggle back to semi-transparent with O key -> composites at 0.4 alpha
    fireEvent.keyDown(window, { key: 'o' });
    expect(underlay.dataset.visible).toBe('true');
    expect(underlay.style.opacity).toBe('0.4');
    expect(semiBtn.getAttribute('aria-pressed')).toBe('true');

    canvasMocks.drawImageSpy.mockClear();
    canvasMocks.drawImageAlphas.length = 0;
    fireEvent.keyDown(window, { key: 'c', metaKey: true });
    await waitFor(() => expect(copySpy).toHaveBeenCalledTimes(2));
    expect(canvasMocks.drawImageSpy).toHaveBeenCalledTimes(1);
    expect(canvasMocks.drawImageAlphas[0]).toBeCloseTo(0.4);

    // Toggle to opaque with H key and back to semi-transparent with H
    fireEvent.keyDown(window, { key: 'h' });
    expect(underlay.dataset.visible).toBe('false');
    expect(underlay.style.opacity).toBe('0');
    fireEvent.keyDown(window, { key: 'h' });
    expect(underlay.dataset.visible).toBe('true');
    expect(underlay.style.opacity).toBe('0.4');

    // Exit screen annotation mode via Escape -> copies composite to clipboard, hides, and clears strokes
    canvasMocks.drawImageSpy.mockClear();
    canvasMocks.drawImageAlphas.length = 0;
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(copySpy).toHaveBeenCalledTimes(3));
    expect(canvasMocks.drawImageSpy).toHaveBeenCalledTimes(1);
    expect(canvasMocks.drawImageAlphas[0]).toBeCloseTo(0.4);
    await waitFor(() => expect(hideSpy).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(exitSpy).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('quick-ink-screen-underlay')).toBeNull();
    expect(
      (screen.getByRole('button', { name: '清空画布' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    // Re-enter and close via X button -> hides without copying
    fireEvent.click(screen.getByRole('button', { name: '屏幕批注' }));
    await screen.findByTestId('quick-ink-screen-underlay');
    fireEvent.click(screen.getByRole('button', { name: '退出屏幕批注' }));
    await waitFor(() => expect(hideSpy).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(exitSpy).toHaveBeenCalledTimes(2));
    expect(copySpy).toHaveBeenCalledTimes(3);
  });

  it('shows an error toast when screen capture fails', async () => {
    vi.spyOn(nativeBridge, 'captureScreen').mockRejectedValue(
      new Error('需要「屏幕录制」权限'),
    );
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: '屏幕批注' }));
    expect(await screen.findByText('需要「屏幕录制」权限')).toBeTruthy();
    expect(screen.queryByTestId('quick-ink-screen-underlay')).toBeNull();
  });

  it('snapshots non-empty dismissed annotation and restores it without being overwritten by empty dismiss', async () => {
    const captureData = {
      dataUrl: 'quickink://app/capture/test-1.png',
      width: 1440,
      height: 900,
      pixelWidth: 2880,
      pixelHeight: 1800,
    };
    const captureSpy = vi
      .spyOn(nativeBridge, 'captureScreen')
      .mockResolvedValue(captureData);
    const hideSpy = vi
      .spyOn(nativeBridge, 'hideWindow')
      .mockResolvedValue(undefined);
    vi.spyOn(nativeBridge, 'exitScreenMode').mockResolvedValue(undefined);

    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: '屏幕批注' }));
    await screen.findByTestId('quick-ink-screen-underlay');

    // Switch to opaque mode and draw a stroke, then close via X
    fireEvent.click(screen.getByRole('button', { name: '不透明' }));
    const stage = screen.getByTestId('quick-ink-stage');
    const surface = stage.querySelector(
      '[data-testid="ink-surface"]',
    ) as HTMLElement;
    dispatchPen(surface, 'pointerdown', 60, 60, 0.6);
    dispatchPen(surface, 'pointermove', 180, 130, 0.7);
    dispatchPen(surface, 'pointerup', 180, 130, 0);
    expect(
      (screen.getByRole('button', { name: '清空画布' }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: '退出屏幕批注' }));
    await waitFor(() => expect(hideSpy).toHaveBeenCalledWith(true));

    // Open and close an empty capture; it must NOT overwrite the saved snapshot
    captureSpy.mockResolvedValue({
      ...captureData,
      dataUrl: 'quickink://app/capture/test-2.png',
    });
    fireEvent.click(screen.getByRole('button', { name: '屏幕批注' }));
    await screen.findByTestId('quick-ink-screen-underlay');
    fireEvent.click(screen.getByRole('button', { name: '退出屏幕批注' }));
    await waitFor(() => expect(hideSpy).toHaveBeenCalledWith(false));

    // Restore last non-empty annotation via native event
    act(() => {
      window.__quickInkEmit?.('restoreLastAnnotation', {
        dataUrl: 'quickink://app/capture/test-1.png',
      });
    });

    const restored = (await screen.findByTestId(
      'quick-ink-screen-underlay',
    )) as HTMLImageElement;
    expect(restored.getAttribute('src')).toBe(
      'quickink://app/capture/test-1.png',
    );
    expect(restored.dataset.visible).toBe('false');
    expect(
      screen
        .getByRole('button', { name: '不透明' })
        .getAttribute('aria-pressed'),
    ).toBe('true');
    expect(
      (screen.getByRole('button', { name: '清空画布' }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
    expect(await screen.findByText('已恢复上次批注')).toBeTruthy();
  });
});

function dispatchPenButton(
  target: HTMLElement,
  type: 'pointerdown' | 'pointermove' | 'pointerup',
  clientX: number,
  clientY: number,
  button: number,
  buttons: number,
  pressure = 0,
) {
  const ev = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX,
    clientY,
    button,
    buttons,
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

describe('QuickInk stylus barrel buttons & flick radial selection', () => {
  beforeEach(() => {
    window.localStorage.clear();
    installCanvasMocks();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('uses lower barrel button as eraser without opening pinned radial menu on contextmenu', async () => {
    render(<App />);
    await act(async () => {});
    const stage = screen.getByTestId('quick-ink-stage');
    const surface = stage.querySelector(
      '[data-testid="ink-surface"]',
    ) as HTMLElement;

    // Draw two strokes first
    dispatchPen(surface, 'pointerdown', 40, 40, 0.6);
    dispatchPen(surface, 'pointermove', 160, 110, 0.7);
    dispatchPen(surface, 'pointerup', 160, 110, 0);
    dispatchPen(surface, 'pointerdown', 40, 180, 0.6);
    dispatchPen(surface, 'pointermove', 160, 220, 0.7);
    dispatchPen(surface, 'pointerup', 160, 220, 0);
    expect(
      (screen.getByRole('button', { name: '清空画布' }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);

    // Lower barrel button (right-click) while hovering must NOT erase (even with synthesized
    // pressure: 0.5) and must never pop up a pinned radial menu on contextmenu.
    dispatchPenButton(surface, 'pointerdown', 100, 75, 2, 2, 0.5);
    act(() => {
      surface.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: 100,
          clientY: 75,
        }),
      );
    });
    dispatchPenButton(surface, 'pointermove', 100, 75, 0, 2, 0.5);
    expect(screen.queryByTestId('quick-ink-radial-menu')).toBeNull();
    expect(
      (screen.getByRole('button', { name: '清空画布' }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);

    // Touching tip down while holding lower barrel button (buttons=3) erases stroke 1
    dispatchPenButton(surface, 'pointermove', 100, 75, 0, 3, 0.6);
    // Lifting tip off while still holding lower barrel button (buttons=2) stops erasing
    dispatchPenButton(surface, 'pointermove', 100, 200, 0, 2, 0.5);
    dispatchPenButton(surface, 'pointerup', 100, 200, 2, 0, 0);

    // Stroke 2 remains intact so Clear stays enabled; pressing tip down on stroke 2 erases it
    expect(
      (screen.getByRole('button', { name: '清空画布' }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
    dispatchPenButton(surface, 'pointerdown', 100, 200, 0, 3, 0.6);
    dispatchPenButton(surface, 'pointerup', 100, 200, 2, 0, 0);
    expect(
      (screen.getByRole('button', { name: '清空画布' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it('uses upper barrel button to flick-select and execute radial actions on release without clicking', async () => {
    render(<App />);
    await act(async () => {});
    const stage = screen.getByTestId('quick-ink-stage');
    const surface = stage.querySelector(
      '[data-testid="ink-surface"]',
    ) as HTMLElement;

    // Upper barrel button (middle-click): down -> fast flick down (slot 3 = pen-red) -> up
    // Default 6 slots: index 0 = top (copy-image-hide), 1..3 = colors, 4..5 = eraser/select
    act(() => {
      const down = new MouseEvent('pointerdown', {
        bubbles: true,
        cancelable: true,
        clientX: 240,
        clientY: 200,
        button: 1,
        buttons: 4,
      });
      Object.defineProperties(down, {
        pointerId: { value: 2 },
        pointerType: { value: 'pen' },
        pressure: { value: 0 },
        isPrimary: { value: true },
      });
      const move = new MouseEvent('pointermove', {
        bubbles: true,
        cancelable: true,
        clientX: 240,
        clientY: 260,
        button: 0,
        buttons: 4,
      });
      Object.defineProperties(move, {
        pointerId: { value: 2 },
        pointerType: { value: 'pen' },
        pressure: { value: 0 },
        isPrimary: { value: true },
      });
      const up = new MouseEvent('pointerup', {
        bubbles: true,
        cancelable: true,
        clientX: 240,
        clientY: 260,
        button: 1,
        buttons: 0,
      });
      Object.defineProperties(up, {
        pointerId: { value: 2 },
        pointerType: { value: 'pen' },
        pressure: { value: 0 },
        isPrimary: { value: true },
      });
      surface.dispatchEvent(down);
      surface.dispatchEvent(move);
      surface.dispatchEvent(up);
    });

    // Ring closed immediately and pen-red became active without any click
    expect(screen.queryByTestId('quick-ink-radial-menu')).toBeNull();
    expect(
      screen
        .getByRole('button', { name: '批注红' })
        .getAttribute('aria-pressed'),
    ).toBe('true');
  });

  it('includes box-select in the default 6-slot radial menu without OCR or undo, moves strokes with pen, clears on Escape, and deletes on Backspace', async () => {
    render(<App />);
    await act(async () => {});
    const stage = screen.getByTestId('quick-ink-stage');
    const surface = stage.querySelector(
      '[data-testid="ink-surface"]',
    ) as HTMLElement;

    // Draw a stroke on the canvas
    dispatchPen(surface, 'pointerdown', 60, 60, 0.6);
    dispatchPen(surface, 'pointermove', 120, 100, 0.7);
    dispatchPen(surface, 'pointerup', 120, 100, 0);

    // Open pinned radial menu: OCR & Undo removed, 框选 present
    fireEvent.keyDown(window, { key: 'Tab' });
    fireEvent.keyUp(window, { key: 'Tab' });
    const radial = await screen.findByTestId('quick-ink-radial-menu');
    expect(radial.querySelectorAll('[role="menuitem"]')).toHaveLength(6);
    expect(
      radial.querySelector('[data-radial-action="ocr-copy-hide"]'),
    ).toBeNull();
    expect(radial.querySelector('[data-radial-action="undo"]')).toBeNull();
    const selectBtn = radial.querySelector('[data-radial-action="select"]');
    expect(selectBtn).toBeTruthy();
    fireEvent.click(selectBtn!);
    expect(
      screen.getByRole('button', { name: '框选' }).getAttribute('aria-pressed'),
    ).toBe('true');

    // Box-select the stroke and drag it to a new position
    dispatchPen(surface, 'pointerdown', 40, 40, 0.5);
    dispatchPen(surface, 'pointermove', 140, 120, 0.5);
    dispatchPen(surface, 'pointerup', 140, 120, 0);

    dispatchPen(surface, 'pointerdown', 90, 80, 0.5);
    dispatchPen(surface, 'pointermove', 220, 160, 0.5);
    dispatchPen(surface, 'pointerup', 220, 160, 0);

    // Escape clears selection without hiding QuickInk window
    const hideSpy = vi
      .spyOn(nativeBridge, 'hideWindow')
      .mockResolvedValue(undefined);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(hideSpy).not.toHaveBeenCalled();

    // Re-select at moved coordinates (old spot no longer hits) and delete via Backspace
    dispatchPen(surface, 'pointerdown', 180, 130, 0.5);
    dispatchPen(surface, 'pointermove', 280, 210, 0.5);
    dispatchPen(surface, 'pointerup', 280, 210, 0);
    fireEvent.keyDown(window, { key: 'Backspace' });
    expect(
      (screen.getByRole('button', { name: '清空画布' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    // Undo restores the deleted stroke
    fireEvent.keyDown(window, { key: 'z', metaKey: true });
    expect(
      (screen.getByRole('button', { name: '清空画布' }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });

  it('pastes plain text onto the canvas and enables copy/clear even without strokes', async () => {
    const copySpy = vi
      .spyOn(nativeBridge, 'copyPng')
      .mockResolvedValue(undefined);
    render(<App />);
    await act(async () => {});

    expect(
      (screen.getByRole('button', { name: '清空画布' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    const pasteEvent = new Event('paste', {
      bubbles: true,
      cancelable: true,
    }) as ClipboardEvent;
    Object.defineProperty(pasteEvent, 'clipboardData', {
      value: {
        getData: (type: string) =>
          type === 'text/plain' ? '函数在闭区间连续' : '',
      },
    });
    act(() => {
      window.dispatchEvent(pasteEvent);
    });

    expect(pasteEvent.defaultPrevented).toBe(true);
    expect(
      (screen.getByRole('button', { name: '清空画布' }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);

    fireEvent.keyDown(window, { key: 'c', metaKey: true });
    await waitFor(() => expect(copySpy).toHaveBeenCalledTimes(1));

    // Undo removes pasted text and disables Clear again
    fireEvent.keyDown(window, { key: 'z', metaKey: true });
    expect(
      (screen.getByRole('button', { name: '清空画布' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it('shows contextual selection bar to resize, recolor, duplicate, and delete pasted text', async () => {
    render(<App />);
    await act(async () => {});
    fireEvent.keyDown(window, { key: 'v' });

    const pasteEvent = new Event('paste', {
      bubbles: true,
      cancelable: true,
    }) as ClipboardEvent;
    Object.defineProperty(pasteEvent, 'clipboardData', {
      value: {
        getData: (type: string) =>
          type === 'text/plain' ? '线性代数特征值' : '',
      },
    });
    act(() => {
      window.dispatchEvent(pasteEvent);
    });

    const bar = await screen.findByTestId('ink-selection-bar');
    expect(bar).toBeTruthy();
    fireEvent.click(bar.querySelector('[aria-label="放大"]')!);
    fireEvent.click(bar.querySelector('[aria-label="缩小"]')!);
    fireEvent.click(bar.querySelector('[aria-label="改为推演蓝"]')!);
    fireEvent.click(bar.querySelector('[aria-label="复制一份"]')!);
    fireEvent.click(bar.querySelector('[aria-label="删除选区"]')!);
  });

  it('pastes clipboard images onto the canvas, enables copy/clear, and supports undo', async () => {
    class MockImage {
      complete = true;
      naturalWidth = 400;
      naturalHeight = 300;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      private _src = '';
      get src() {
        return this._src;
      }
      set src(value: string) {
        this._src = value;
        queueMicrotask(() => this.onload?.());
      }
    }
    vi.stubGlobal('Image', MockImage);
    try {
      const copySpy = vi
        .spyOn(nativeBridge, 'copyPng')
        .mockResolvedValue(undefined);
      render(<App />);
      await act(async () => {});

      expect(
        (screen.getByRole('button', { name: '清空画布' }) as HTMLButtonElement)
          .disabled,
      ).toBe(true);

      const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
      const imageFile = new File([pngBytes], 'clip.png', { type: 'image/png' });
      const pasteEvent = new Event('paste', {
        bubbles: true,
        cancelable: true,
      }) as ClipboardEvent;
      Object.defineProperty(pasteEvent, 'clipboardData', {
        value: {
          items: [
            {
              kind: 'file',
              type: 'image/png',
              getAsFile: () => imageFile,
            },
          ],
          files: [imageFile],
          getData: () => '',
        },
      });
      act(() => {
        window.dispatchEvent(pasteEvent);
      });

      expect(pasteEvent.defaultPrevented).toBe(true);
      await waitFor(() =>
        expect(
          (
            screen.getByRole('button', {
              name: '清空画布',
            }) as HTMLButtonElement
          ).disabled,
        ).toBe(false),
      );
      expect(await screen.findByTestId('ink-selection-bar')).toBeTruthy();

      fireEvent.keyDown(window, { key: 'c', metaKey: true });
      await waitFor(() => expect(copySpy).toHaveBeenCalledTimes(1));

      // Undo removes pasted image and disables Clear again
      fireEvent.keyDown(window, { key: 'z', metaKey: true });
      expect(
        (screen.getByRole('button', { name: '清空画布' }) as HTMLButtonElement)
          .disabled,
      ).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
