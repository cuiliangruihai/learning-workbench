import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  clearImageCache,
  createInkImageItem,
  encodeAndReleasePng,
  ensureImagesLoaded,
  getCachedImage,
  InkRenderer,
} from '@workbench/ink-kit';
import { App } from '../App';
import { DEFAULT_CONFIG } from '../actions';

describe('QuickInk resource lifetime', () => {
  it('opens the first native request after subscribing and releases the canvas on hide', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const calls: string[] = [];
    window.webkit = {
      messageHandlers: {
        quickInk: {
          postMessage(body) {
            const { reqId, cmd } = body as { reqId: string; cmd: string };
            calls.push(cmd);
            if (cmd === 'ready') window.__quickInkEmit?.('openSettings', {});
            const result =
              cmd === 'loadConfig'
                ? DEFAULT_CONFIG
                : cmd === 'captureScreen'
                  ? {
                      dataUrl: 'quickink://app/capture/test.png',
                      width: 1440,
                      height: 900,
                      pixelWidth: 2880,
                      pixelHeight: 1800,
                    }
                  : {};
            window.__quickInkResolve?.(reqId, true, result);
          },
        },
      },
    };
    render(<App />);
    const stage = screen.getByTestId('quick-ink-stage');
    vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 1440, 900),
    );
    fireEvent.click(await screen.findByRole('button', { name: '关闭设置' }));
    expect(stage.querySelector('canvas')).toBeNull();
    expect(calls).toEqual(['loadConfig', 'ready', 'hideWindow']);
    const show = () =>
      act(async () => {
        window.__quickInkEmit?.('startScreenAnnotation', {});
      });
    await show();
    const layers = [...stage.querySelectorAll('canvas')];
    expect(layers).toHaveLength(4);
    fireEvent.click(screen.getByRole('button', { name: '推演蓝' }));
    fireEvent.resize(window);
    fireEvent.resize(window);
    expect(calls).not.toContain('lockTablet');
    fireEvent.click(screen.getByRole('button', { name: '设置' }));
    fireEvent.click(screen.getByRole('button', { name: '关闭设置' }));
    await waitFor(() =>
      expect(calls.slice(-2)).toEqual(['unlockTablet', 'lockTablet']),
    );
    act(() => window.__quickInkEmit?.('panelHidden', {}));
    expect(stage.querySelector('canvas')).toBeNull();
    expect(layers.every((canvas) => canvas.width === 0)).toBe(true);
    expect(screen.queryByTestId('quick-ink-screen-underlay')).toBeNull();
    await show();
    expect(stage.querySelectorAll('canvas')).toHaveLength(4);
    expect(
      screen
        .getByRole('button', { name: '推演蓝' })
        .getAttribute('aria-pressed'),
    ).toBe('true');
  });

  it('keeps active ink local in device pixels and restores the full layer for moving selections', () => {
    vi.stubGlobal('devicePixelRatio', 2);
    const setTransform = vi.fn();
    const clearRect = vi.fn();
    const noop = () => {};
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      setTransform,
      clearRect,
      beginPath: noop,
      arc: noop,
      fill: noop,
      moveTo: noop,
      lineTo: noop,
      closePath: noop,
    } as unknown as CanvasRenderingContext2D);
    const stage = document.createElement('div');
    stage.getBoundingClientRect = () => new DOMRect(0, 0, 1440, 900);
    const r = new InkRenderer(stage, noop);
    const view = r.viewport(2, 10, 30);
    const stroke = {
      tool: 'pen' as const,
      color: 'ink' as const,
      width: 3,
      points: [230, 140, 0.5],
    };
    const layer = r.activeCanvas;
    r.renderActive(view, stroke, 'light');
    expect([layer.width, layer.height]).toEqual([256, 256]);
    expect(layer.style.transform).toContain('384px, 128px');
    expect(setTransform).toHaveBeenLastCalledWith(4, 0, 0, 4, -808, -376);
    r.renderActive(view, stroke, 'light');
    expect(clearRect).toHaveBeenLastCalledWith(0, 0, 256, 256);
    r.renderActive(view, stroke, 'light', [310, 150, 0.6]);
    expect(layer.width).toBe(512);
    r.renderActiveTransformed(
      view,
      [{ ...stroke, id: '1', createdAt: 0, bbox: [220, 130, 240, 150] }],
      1,
      2,
      'light',
    );
    expect([layer.width, layer.height]).toEqual([2880, 1800]);
    expect(layer.style.transform).toBe('');
    r.renderActive(view, { ...stroke, points: [729, 479, 0.5] }, 'light');
    expect([layer.width, layer.height]).toEqual([64, 264]);
    r.clearActive();
    expect(clearRect).toHaveBeenLastCalledWith(0, 0, 64, 264);
    r.destroy();
  });

  it('shares an image decode between paint and export, discarding stale completions', async () => {
    const images: { onload?: () => void }[] = [];
    vi.stubGlobal(
      'Image',
      class {
        onload?: () => void;
        constructor() {
          images.push(this);
        }
      },
    );
    const src = 'data:image/png;base64,AA==';
    const item = createInkImageItem(src, 0, 0, 32, 32)!;
    const onLoad = vi.fn();
    expect(getCachedImage(src, onLoad)).toBeNull();
    const ready = ensureImagesLoaded([item, item]);
    expect(images).toHaveLength(1);
    clearImageCache();
    expect(getCachedImage(src)).toBeNull();
    images[0].onload?.();
    await ready;
    expect(onLoad).not.toHaveBeenCalled();
    expect(getCachedImage(src)).toBeNull();
    images[1].onload?.();
    await ensureImagesLoaded([item]);
    expect(getCachedImage(src)).toBe(images[1]);
    expect(images).toHaveLength(2);
    clearImageCache();
  });

  it('drops export pixels immediately after encoding, including readback failure', () => {
    const canvas = document.createElement('canvas');
    const encode = vi
      .spyOn(canvas, 'toDataURL')
      .mockReturnValue('data:image/png;base64,AAAA');
    expect(encodeAndReleasePng(canvas)).toMatchObject({
      width: 300,
      height: 150,
      base64: 'AAAA',
    });
    expect(canvas.width).toBe(0);
    canvas.width = 2880;
    encode.mockImplementation(() => {
      throw new Error('readback failed');
    });
    expect(() => encodeAndReleasePng(canvas)).toThrow('readback failed');
    expect(canvas.width).toBe(0);
  });
});
