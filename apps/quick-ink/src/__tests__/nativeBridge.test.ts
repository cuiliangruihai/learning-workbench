import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_CONFIG } from '../actions';
import { nativeBridge } from '../nativeBridge';

function installNativeHandler(
  responder: (msg: {
    reqId: string;
    cmd: string;
    payload: Record<string, unknown>;
  }) => void,
) {
  const calls: Array<{
    reqId: string;
    cmd: string;
    payload: Record<string, unknown>;
  }> = [];
  window.webkit = {
    messageHandlers: {
      quickInk: {
        postMessage(body: unknown) {
          const msg = body as {
            reqId: string;
            cmd: string;
            payload: Record<string, unknown>;
          };
          calls.push(msg);
          responder(msg);
        },
      },
    },
  };
  return calls;
}

describe('QuickInk nativeBridge', () => {
  it('routes native WebKit calls, resolves results, and propagates native errors', async () => {
    const calls = installNativeHandler((msg) => {
      if (msg.cmd === 'runOcr') {
        window.__quickInkResolve?.(msg.reqId, true, {
          text: '公式',
          candidates: ['公式'],
          confidence: 0.96,
          latencyMs: 42,
        });
      } else if (msg.cmd === 'copyText') {
        window.__quickInkResolve?.(msg.reqId, false, { message: '剪贴板繁忙' });
      } else if (msg.cmd === 'hideWindow') {
        window.__quickInkResolve?.(msg.reqId, false, '窗口已关闭');
      } else if (msg.cmd === 'setPinned') {
        window.__quickInkResolve?.(msg.reqId, false, null);
      } else if (msg.cmd === 'captureScreen') {
        window.__quickInkResolve?.(msg.reqId, true, {
          dataUrl: 'data:image/png;base64,SCREEN',
          width: 1440,
          height: 900,
          pixelWidth: 2880,
          pixelHeight: 1800,
        });
      } else if (msg.cmd === 'exitScreenMode') {
        window.__quickInkResolve?.(msg.reqId, true, {});
      }
    });

    expect(nativeBridge.isNative).toBe(true);
    const ocr = await nativeBridge.runOcr('BASE64');
    expect(ocr.text).toBe('公式');
    expect(calls[0]).toMatchObject({
      cmd: 'runOcr',
      payload: {
        pngBase64: 'BASE64',
        languages: ['zh-Hans', 'en-US'],
        usesLanguageCorrection: true,
      },
    });

    const capture = await nativeBridge.captureScreen();
    expect(capture).toMatchObject({
      dataUrl: 'data:image/png;base64,SCREEN',
      width: 1440,
      height: 900,
    });
    await expect(nativeBridge.exitScreenMode()).resolves.toBeUndefined();

    await expect(nativeBridge.copyText('abc')).rejects.toThrow('剪贴板繁忙');
    await expect(nativeBridge.hideWindow()).rejects.toThrow('窗口已关闭');
    await expect(nativeBridge.setPinned(true)).rejects.toThrow(
      '无法完成操作，重启 QuickInk 后重试',
    );
  });

  it('rejects stalled native calls on timeout and ignores late resolutions', async () => {
    vi.useFakeTimers();
    const calls = installNativeHandler(() => {});

    const pending = nativeBridge.copyPng('IMG');
    const assertion = expect(pending).rejects.toThrow('操作超时，重试一次');
    await vi.advanceTimersByTimeAsync(8000);
    await assertion;

    // Late resolution after timeout must be a safe no-op
    expect(() =>
      window.__quickInkResolve?.(calls[0].reqId, true, undefined),
    ).not.toThrow();
  });

  it('delivers native events to active subscribers and stops after unsubscribe', () => {
    const received: unknown[] = [];
    const off = nativeBridge.on('tabletStatus', (payload) =>
      received.push(payload),
    );
    window.__quickInkEmit?.('tabletStatus', { locked: true });
    off();
    window.__quickInkEmit?.('tabletStatus', { locked: false });
    window.__quickInkEmit?.('unsubscribedEvent', { ignored: true });
    expect(received).toEqual([{ locked: true }]);
  });

  it('falls back safely on corrupt localStorage and native loadConfig failures', async () => {
    window.localStorage.setItem('quick-ink:config:v1', '{broken-json');
    expect(await nativeBridge.loadConfig()).toEqual(DEFAULT_CONFIG);

    installNativeHandler((msg) => {
      window.__quickInkResolve?.(msg.reqId, false, 'read error');
    });
    expect(await nativeBridge.loadConfig()).toEqual(DEFAULT_CONFIG);
  });

  it('handles browser fallbacks for OCR, screen capture, tablet status, clipboard, and PNG save', async () => {
    expect(nativeBridge.isNative).toBe(false);
    await expect(nativeBridge.runOcr('AAA')).rejects.toThrow(
      '手写识别仅在 macOS 应用中可用',
    );
    await expect(nativeBridge.captureScreen()).rejects.toThrow(
      '屏幕批注仅在 macOS 应用中可用',
    );
    await expect(nativeBridge.exitScreenMode()).resolves.toBeUndefined();
    expect(
      await nativeBridge.lockTablet({
        canvasInsets: { left: 0, top: 0, width: 400, height: 300 },
        rotation: 0,
        lockAspectRatio: true,
      }),
    ).toEqual({
      available: false,
      locked: false,
      backend: null,
      deviceName: null,
      error: null,
    });
    expect((await nativeBridge.unlockTablet()).locked).toBe(false);
    expect((await nativeBridge.getTabletStatus()).available).toBe(false);

    const writeText = vi.fn().mockResolvedValue(undefined);
    const readText = vi.fn().mockResolvedValue('pasted');
    vi.stubGlobal('navigator', { clipboard: { writeText, readText } });
    await nativeBridge.copyText('hello');
    expect(writeText).toHaveBeenCalledWith('hello');
    await expect(nativeBridge.readText()).resolves.toBe('pasted');
    await expect(nativeBridge.readClipboardContent()).resolves.toEqual({
      text: 'pasted',
      html: '',
    });
    await expect(nativeBridge.readClipboardPayload()).resolves.toEqual({
      imageDataUrl: null,
      imageWidth: 0,
      imageHeight: 0,
      text: 'pasted',
      html: '',
    });

    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});
    const saved = await nativeBridge.savePng('AAAA');
    expect(saved.path).toMatch(/^QuickInk-\d+\.png$/);
    expect(clickSpy).toHaveBeenCalledTimes(1);
  });
});
