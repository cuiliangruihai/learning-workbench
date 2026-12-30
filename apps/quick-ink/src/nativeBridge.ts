import { DEFAULT_CONFIG, normalizeQuickInkConfig } from './actions';
import type {
  HotkeySpec,
  NativeOcrResult,
  NativeTabletStatus,
  QuickInkConfig,
  ScreenCaptureResult,
} from './types';

interface WebKitHandler {
  postMessage: (body: unknown) => void;
}

declare global {
  interface Window {
    webkit?: {
      messageHandlers?: {
        quickInk?: WebKitHandler;
      };
    };
    __quickInkResolve?: (reqId: string, ok: boolean, payload: unknown) => void;
    __quickInkEmit?: (event: string, payload: unknown) => void;
  }
}

const LOCAL_CONFIG_KEY = 'quick-ink:config:v1';

type EventListener = (payload: unknown) => void;

class QuickInkNativeBridge {
  private reqCounter = 0;
  private pending = new Map<
    string,
    {
      resolve: (value: unknown) => void;
      reject: (err: Error) => void;
      timer: number;
    }
  >();
  private listeners = new Map<string, Set<EventListener>>();

  constructor() {
    if (typeof window !== 'undefined') {
      window.__quickInkResolve = (reqId, ok, payload) => {
        const entry = this.pending.get(reqId);
        if (!entry) return;
        this.pending.delete(reqId);
        window.clearTimeout(entry.timer);
        if (ok) {
          entry.resolve(payload);
        } else {
          const message =
            typeof payload === 'string'
              ? payload
              : typeof (payload as { message?: unknown })?.message === 'string'
                ? String((payload as { message: string }).message)
                : '原生调用失败';
          entry.reject(new Error(message));
        }
      };

      window.__quickInkEmit = (event, payload) => {
        const set = this.listeners.get(event);
        if (!set) return;
        for (const fn of set) fn(payload);
      };
    }
  }

  get isNative(): boolean {
    return Boolean(
      typeof window !== 'undefined' && window.webkit?.messageHandlers?.quickInk,
    );
  }

  on(event: string, listener: EventListener): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
    };
  }

  private invoke<T>(
    cmd: string,
    payload: Record<string, unknown> = {},
    timeoutMs = 8000,
  ): Promise<T> {
    const handler =
      typeof window !== 'undefined'
        ? window.webkit?.messageHandlers?.quickInk
        : null;
    if (!handler) {
      return Promise.reject(new Error('非 macOS 原生环境'));
    }
    const reqId = `qi-${++this.reqCounter}`;
    return new Promise<T>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.pending.delete(reqId);
        reject(new Error('原生操作超时'));
      }, timeoutMs);
      this.pending.set(reqId, {
        resolve: (v) => resolve(v as T),
        reject,
        timer,
      });
      handler.postMessage({ reqId, cmd, payload });
    });
  }

  async loadConfig(): Promise<QuickInkConfig> {
    if (this.isNative) {
      try {
        const data = await this.invoke<unknown>('loadConfig');
        return normalizeQuickInkConfig(data);
      } catch {
        return normalizeQuickInkConfig(DEFAULT_CONFIG);
      }
    }
    try {
      const raw = window.localStorage?.getItem(LOCAL_CONFIG_KEY);
      return normalizeQuickInkConfig(raw ? JSON.parse(raw) : null);
    } catch {
      return normalizeQuickInkConfig(DEFAULT_CONFIG);
    }
  }

  async saveConfig(config: QuickInkConfig): Promise<void> {
    try {
      window.localStorage?.setItem(LOCAL_CONFIG_KEY, JSON.stringify(config));
    } catch {
      // ignore
    }
    if (this.isNative) {
      await this.invoke('saveConfig', { config });
    }
  }

  async updateHotkey(hotkey: HotkeySpec): Promise<void> {
    if (this.isNative) {
      await this.invoke('updateHotkey', { hotkey });
    }
  }

  async setLaunchAtLogin(enabled: boolean): Promise<void> {
    if (this.isNative) {
      await this.invoke('setLaunchAtLogin', { enabled });
    }
  }

  async copyPng(base64: string): Promise<void> {
    if (this.isNative) {
      await this.invoke('copyPng', { pngBase64: base64 });
      return;
    }
    // Browser dev fallback
    if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
      const bin = atob(base64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const blob = new Blob([bytes], { type: 'image/png' });
      await navigator.clipboard.write([
        new ClipboardItem({ 'image/png': blob }),
      ]);
      return;
    }
    throw new Error('当前浏览器环境不支持写入图片剪贴板');
  }

  async copyText(text: string): Promise<void> {
    if (this.isNative) {
      await this.invoke('copyText', { text });
      return;
    }
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
    throw new Error('剪贴板不可用');
  }

  async savePng(base64: string): Promise<{ path: string }> {
    if (this.isNative) {
      return this.invoke<{ path: string }>('savePng', { pngBase64: base64 });
    }
    const link = document.createElement('a');
    link.href = `data:image/png;base64,${base64}`;
    link.download = `QuickInk-${Date.now()}.png`;
    link.click();
    return { path: link.download };
  }

  async runOcr(base64: string): Promise<NativeOcrResult> {
    if (this.isNative) {
      return this.invoke<NativeOcrResult>(
        'runOcr',
        {
          pngBase64: base64,
          languages: ['zh-Hans', 'en-US'],
          usesLanguageCorrection: true,
        },
        15000,
      );
    }
    throw new Error('手写 OCR 仅在 macOS 原生应用中可用');
  }

  async lockTablet(options: {
    canvasInsets: { left: number; top: number; width: number; height: number };
    rotation: 0 | 90 | 270;
    lockAspectRatio: boolean;
  }): Promise<NativeTabletStatus> {
    if (!this.isNative) {
      return {
        available: false,
        locked: false,
        backend: null,
        deviceName: null,
        error: null,
      };
    }
    return this.invoke<NativeTabletStatus>('lockTablet', options);
  }

  async unlockTablet(): Promise<NativeTabletStatus> {
    if (!this.isNative) {
      return {
        available: false,
        locked: false,
        backend: null,
        deviceName: null,
        error: null,
      };
    }
    return this.invoke<NativeTabletStatus>('unlockTablet');
  }

  async getTabletStatus(): Promise<NativeTabletStatus> {
    if (!this.isNative) {
      return {
        available: false,
        locked: false,
        backend: null,
        deviceName: null,
        error: null,
      };
    }
    return this.invoke<NativeTabletStatus>('getTabletStatus');
  }

  async captureScreen(): Promise<ScreenCaptureResult> {
    if (this.isNative) {
      return this.invoke<ScreenCaptureResult>('captureScreen', {}, 30000);
    }
    throw new Error('屏幕批注仅在 macOS 原生应用中可用');
  }

  async exitScreenMode(): Promise<void> {
    if (this.isNative) {
      await this.invoke('exitScreenMode');
    }
  }

  async hideWindow(): Promise<void> {
    if (this.isNative) {
      await this.invoke('hideWindow');
    }
  }

  async setPinned(pinned: boolean): Promise<void> {
    if (this.isNative) {
      await this.invoke('setPinned', { pinned });
    }
  }

  startWindowDrag(): void {
    if (this.isNative) {
      void this.invoke('startWindowDrag').catch(() => {});
    }
  }
}

export const nativeBridge = new QuickInkNativeBridge();
