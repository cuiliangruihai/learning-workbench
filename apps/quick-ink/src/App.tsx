import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import {
  BoxSelect,
  Check,
  Copy,
  Eraser,
  Grid,
  Monitor,
  Settings,
  Trash2,
  X,
} from 'lucide-react';
import {
  clearImageCache,
  countDocumentImages,
  countDocumentStrokes,
  countDocumentTexts,
  ensureImagesLoaded,
  exportInkDocumentToPng,
  exportStrokesToOcrPng,
  extractImageBlobFromClipboardEvent,
  extractReadableTextFromClipboard,
  InkEngine,
  readImageBlob,
  type InkColorRole,
  type InkDocumentV1,
  type InkEngineState,
  type InkPaperTemplate,
  type InkTheme,
} from '@workbench/ink-kit';
import {
  RadialMenu,
  sectorIndexFromDelta,
  SelectionActionBar,
  type RadialMenuItem,
} from '@workbench/ink-kit/radial';
import '@workbench/ink-kit/radial.css';
import { ACTION_META_MAP, DEFAULT_CONFIG } from './actions';
import { renderQuickInkActionIcon } from './ActionIcon';
import { nativeBridge } from './nativeBridge';
import { RadialConfigModal } from './RadialConfigModal';
import { exportScreenCompositeToPng } from './screenExport';
import type {
  HotkeySpec,
  QuickInkActionId,
  QuickInkConfig,
  ScreenCaptureResult,
} from './types';

const PAPER_ORDER: readonly InkPaperTemplate[] = [
  'dot',
  'grid',
  'ruled',
  'blank',
];
const PAPER_LABELS: Record<InkPaperTemplate, string> = {
  dot: '点阵',
  grid: '网格',
  ruled: '横线',
  blank: '空白',
};

const PEN_SWATCHES: readonly {
  id: 'pen-ink' | 'pen-blue' | 'pen-red' | 'pen-highlight';
  color: InkColorRole;
  tool: 'pen' | 'highlighter';
  label: string;
  shortcut: string;
  light: string;
  dark: string;
}[] = [
  {
    id: 'pen-ink',
    color: 'ink',
    tool: 'pen',
    label: '墨黑',
    shortcut: '1',
    light: '#23221F',
    dark: '#ECEAE2',
  },
  {
    id: 'pen-blue',
    color: 'blue',
    tool: 'pen',
    label: '推演蓝',
    shortcut: '2',
    light: '#1E56A0',
    dark: '#6AA6F8',
  },
  {
    id: 'pen-red',
    color: 'accent',
    tool: 'pen',
    label: '批注红',
    shortcut: '3',
    light: '#C44525',
    dark: '#F07855',
  },
  {
    id: 'pen-highlight',
    color: 'highlight',
    tool: 'highlighter',
    label: '荧光笔',
    shortcut: '4',
    light: '#EBBD34',
    dark: '#F5C842',
  },
];

function formatQuickInkError(err: unknown, fallback: string): string {
  if (err instanceof Error) {
    const msg = err.message.trim();
    if (/[\u4e00-\u9fff]/.test(msg)) return msg;
  }
  console.warn('[QuickInk]', err);
  return fallback;
}

// Underlay opacity corresponding to canvas translucency modes:
// 'semi' lets 40% of the captured screen bleed through the paper;
// 'opaque' hides the screen completely behind 100% solid paper.
const SEMI_CANVAS_UNDERLAY_OPACITY = 0.4;
type BoardOpacityMode = 'semi' | 'opaque';

const INITIAL_ENGINE_STATE: InkEngineState = {
  tool: 'pen',
  color: 'ink',
  penWidth: 3.0,
  paper: 'grid',
  penOnlyMode: 'auto',
  barrelAction: 'eraser',
  stabilizer: 'smooth',
  canvasLocked: true,
  singlePage: true,
  detectedStylus: false,
  zoom: 1,
  panX: 0,
  panY: 0,
  canUndo: false,
  canRedo: false,
  activePageId: 'page-1',
  pages: [{ id: 'page-1', role: 'scratch', label: '演草', strokeCount: 0 }],
  totalStrokes: 0,
  totalTexts: 0,
  totalImages: 0,
  selectionCount: 0,
  selectionScreenRect: null,
  isDirty: false,
  activeModifier: 'none',
};

function resolveTheme(mode: QuickInkConfig['theme']): InkTheme {
  if (mode === 'light' || mode === 'dark') return mode;
  if (
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-color-scheme: dark)').matches
  ) {
    return 'dark';
  }
  return 'light';
}

interface RadialState {
  x: number;
  y: number;
  originX: number;
  originY: number;
  mode: 'holding' | 'pinned';
  hoveredIndex: number | null;
  openedAt: number;
}

export function App() {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<InkEngine | null>(null);
  const brushRef = useRef({
    tool: INITIAL_ENGINE_STATE.tool,
    color: INITIAL_ENGINE_STATE.color,
    penWidth: INITIAL_ENGINE_STATE.penWidth,
  });
  const underlayImgRef = useRef<HTMLImageElement | null>(null);
  const lastDismissedSessionRef = useRef<{
    doc: InkDocumentV1;
    capture: ScreenCaptureResult;
    boardOpacityMode: BoardOpacityMode;
  } | null>(null);
  const pendingRestoreDocRef = useRef<InkDocumentV1 | null>(null);
  const settingsOnlyRef = useRef(false);
  const capturingRef = useRef(false);
  const lastPointerRef = useRef<{ x: number; y: number }>({ x: 320, y: 240 });
  const hasPointerPosRef = useRef(false);
  const lastPasteAtRef = useRef(0);
  const toastTimerRef = useRef<number | null>(null);

  const [config, setConfig] = useState<QuickInkConfig>(DEFAULT_CONFIG);
  const configRef = useRef(config);
  configRef.current = config;
  const configDirtyRef = useRef(false);

  const [systemDark, setSystemDark] = useState<boolean>(() =>
    typeof window !== 'undefined'
      ? Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches)
      : false,
  );
  const resolvedTheme: InkTheme = useMemo(
    () =>
      config.theme === 'system'
        ? systemDark
          ? 'dark'
          : 'light'
        : config.theme,
    [config.theme, systemDark],
  );
  const resolvedThemeRef = useRef(resolvedTheme);
  resolvedThemeRef.current = resolvedTheme;

  const [engineState, setEngineState] =
    useState<InkEngineState>(INITIAL_ENGINE_STATE);
  const [radialMenu, setRadialMenuState] = useState<RadialState | null>(null);
  const radialMenuRef = useRef(radialMenu);
  const setRadialMenu = useCallback(
    (
      next:
        RadialState | null | ((prev: RadialState | null) => RadialState | null),
    ) => {
      const resolved =
        typeof next === 'function' ? next(radialMenuRef.current) : next;
      radialMenuRef.current = resolved;
      setRadialMenuState(resolved);
    },
    [],
  );

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsOnly, setSettingsOnly] = useState(false);
  const [copiedFlash, setCopiedFlash] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [screenCapture, setScreenCapture] =
    useState<ScreenCaptureResult | null>(null);
  const [boardOpacityMode, setBoardOpacityMode] =
    useState<BoardOpacityMode>('semi');
  const screenCaptureRef = useRef(screenCapture);
  screenCaptureRef.current = screenCapture;
  const boardOpacityModeRef = useRef(boardOpacityMode);
  boardOpacityModeRef.current = boardOpacityMode;

  const showToast = useCallback((message: string, durationMs = 1800) => {
    setToast(message);
    if (toastTimerRef.current !== null)
      window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToast(null);
    }, durationMs);
  }, []);

  // Track macOS system dark mode
  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (!mq) return;
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  // Reflect theme onto <html>
  useEffect(() => {
    document.documentElement.dataset.theme = resolvedTheme;
    engineRef.current?.setTheme(resolvedTheme);
  }, [resolvedTheme]);

  // Load persisted config on mount
  useEffect(() => {
    let alive = true;
    void nativeBridge.loadConfig().then((loaded) => {
      if (!alive) return;
      void nativeBridge.ready().catch(() => {});
      if (configDirtyRef.current) return;
      setConfig(loaded);
      engineRef.current?.setPaper(loaded.paper);
      engineRef.current?.setStabilizer(loaded.stabilizer);
    });
    return () => {
      alive = false;
    };
  }, []);

  const persistConfig = useCallback((next: QuickInkConfig) => {
    configDirtyRef.current = true;
    setConfig(next);
    void nativeBridge.saveConfig(next).catch(() => {});
  }, []);

  const handleHotkeyChange = useCallback(
    (hotkey: HotkeySpec) => {
      const next = { ...configRef.current, hotkey };
      persistConfig(next);
      void nativeBridge
        .updateHotkey(hotkey)
        .then(() => showToast(`快捷键已更新：${hotkey.label}`))
        .catch((err: unknown) =>
          showToast(
            formatQuickInkError(err, '无法更新快捷键，换一个组合键重试'),
          ),
        );
    },
    [persistConfig, showToast],
  );

  const handleLaunchAtLoginChange = useCallback(
    (enabled: boolean) => {
      const next = { ...configRef.current, launchAtLogin: enabled };
      persistConfig(next);
      void nativeBridge.setLaunchAtLogin(enabled).catch(() => {});
    },
    [persistConfig],
  );

  // Tablet lock sync helper
  const syncTabletLock = useCallback(
    async (wantLock: boolean) => {
      if (!nativeBridge.isNative) return;
      if (!wantLock) {
        await nativeBridge.unlockTablet().catch(() => null);
        return;
      }
      const el = stageRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const status = await nativeBridge
        .lockTablet({
          canvasInsets: {
            left: Math.round(rect.left),
            top: Math.round(rect.top),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          },
          rotation: configRef.current.tabletRotation,
          lockAspectRatio: configRef.current.tabletAspectLock,
        })
        .catch((err: unknown) => ({
          error: formatQuickInkError(
            err,
            '无法锁定数位板区域，重新唤出画板重试',
          ),
        }));
      if (status.error) showToast(status.error, 2600);
    },
    [showToast],
  );

  // AppKit owns activation and window geometry. Only resume a lock paused by settings here.
  const pausedForSettings = useRef(false);
  useEffect(() => {
    if (!nativeBridge.isNative) return;
    if (!screenCapture) {
      pausedForSettings.current = false;
      return;
    }
    if (pausedForSettings.current === settingsOpen) return;
    pausedForSettings.current = settingsOpen;
    void syncTabletLock(!settingsOpen);
  }, [screenCapture, settingsOpen, syncTabletLock]);

  const snapshotActiveSession = useCallback((): boolean => {
    const capture = screenCaptureRef.current;
    const engine = engineRef.current;
    if (!capture || !engine) return false;
    const doc = engine.getDocument();
    const hasAny =
      countDocumentStrokes(doc) > 0 ||
      countDocumentTexts(doc) > 0 ||
      countDocumentImages(doc) > 0;
    if (hasAny) {
      lastDismissedSessionRef.current = {
        doc,
        capture,
        boardOpacityMode: boardOpacityModeRef.current,
      };
    }
    return hasAny;
  }, []);

  // Listen to native panel lifecycle events
  useEffect(() => {
    const offStatus = nativeBridge.on('tabletStatus', (status) => {
      const error = (status as { error?: unknown } | null)?.error;
      if (typeof error === 'string') showToast(error, 2600);
    });
    const offHidden = nativeBridge.on('panelHidden', () => {
      setRadialMenu(null);
      setSettingsOpen(false);
      settingsOnlyRef.current = false;
      setSettingsOnly(false);
      if (screenCaptureRef.current) {
        snapshotActiveSession();
        screenCaptureRef.current = null;
        setScreenCapture(null);
        setBoardOpacityMode('semi');
      }
    });
    const offRestore = nativeBridge.on('restoreLastAnnotation', (payload) => {
      const saved = lastDismissedSessionRef.current;
      if (!saved) return;
      const nextUrl = (payload as { dataUrl?: unknown } | null)?.dataUrl;
      pendingRestoreDocRef.current = saved.doc;
      setRadialMenu(null);
      setSettingsOpen(false);
      settingsOnlyRef.current = false;
      setSettingsOnly(false);
      setBoardOpacityMode(saved.boardOpacityMode);
      setScreenCapture(
        typeof nextUrl === 'string' && nextUrl
          ? { ...saved.capture, dataUrl: nextUrl }
          : saved.capture,
      );
      showToast('已恢复上次批注', 1400);
    });
    const offOpenSettings = nativeBridge.on('openSettings', () => {
      setRadialMenu(null);
      if (!screenCaptureRef.current) {
        settingsOnlyRef.current = true;
        setSettingsOnly(true);
      }
      setSettingsOpen(true);
    });
    return () => {
      offStatus();
      offHidden();
      offRestore();
      offOpenSettings();
    };
  }, [setRadialMenu, showToast, snapshotActiveSession]);

  const clearCanvas = useCallback(
    (opts?: { silent?: boolean }) => {
      const engine = engineRef.current;
      if (!engine) return;
      engine.clearActivePage();
      if (!opts?.silent) {
        showToast('已清空画布，按 ⌘Z 撤销', 2400);
      }
    },
    [showToast],
  );

  const exportCurrentPng = useCallback(
    async (backgroundOverride?: 'transparent' | 'paper') => {
      const engine = engineRef.current;
      if (!engine) return null;
      const doc = engine.getDocument();
      const background = backgroundOverride ?? configRef.current.copyBackground;
      const capture = screenCaptureRef.current;
      const opacity =
        boardOpacityModeRef.current === 'semi'
          ? SEMI_CANVAS_UNDERLAY_OPACITY
          : 0;

      if (capture && opacity > 0) {
        return exportScreenCompositeToPng(doc, {
          theme: resolvedThemeRef.current,
          background,
          capture,
          opacity,
          image: underlayImgRef.current,
        });
      }

      const activePage =
        doc.pages.find((p) => p.id === doc.activePageId) ?? doc.pages[0];
      await ensureImagesLoaded(activePage?.images);
      return exportInkDocumentToPng(doc, {
        theme: resolvedThemeRef.current,
        background,
        paperTemplate: configRef.current.paper,
        padding: 24,
        scale: 2,
      });
    },
    [],
  );

  const startScreenAnnotation = useCallback(async () => {
    if (capturingRef.current) return;
    capturingRef.current = true;
    setRadialMenu(null);
    setSettingsOpen(false);
    settingsOnlyRef.current = false;
    setSettingsOnly(false);
    try {
      const capture = await nativeBridge.captureScreen();
      setScreenCapture(capture);
      setBoardOpacityMode('semi');
    } catch (err) {
      showToast(
        formatQuickInkError(err, '无法截取屏幕，检查屏幕录制权限后重试'),
        3200,
      );
    } finally {
      capturingRef.current = false;
    }
  }, [showToast]);

  useEffect(() => {
    return nativeBridge.on('startScreenAnnotation', () => {
      void startScreenAnnotation();
    });
  }, [startScreenAnnotation]);

  const toggleScreenUnderlay = useCallback(() => {
    if (!screenCaptureRef.current) return;
    setBoardOpacityMode((prev) => (prev === 'semi' ? 'opaque' : 'semi'));
  }, []);

  const exitScreenAnnotation = useCallback(() => {
    if (!screenCaptureRef.current) return;
    const hadContent = snapshotActiveSession();
    screenCaptureRef.current = null;
    setRadialMenu(null);
    setScreenCapture(null);
    setBoardOpacityMode('semi');
    void nativeBridge
      .hideWindow(hadContent)
      .catch(() => {})
      .finally(() => {
        void nativeBridge.exitScreenMode(hadContent).catch(() => {});
      });
  }, [snapshotActiveSession]);

  const finishScreenAnnotationToClipboard = useCallback(async () => {
    if (!screenCaptureRef.current) return;
    const exported = await exportCurrentPng().catch((err: unknown) => {
      showToast(formatQuickInkError(err, '无法导出图片，重试一次'), 2400);
      return undefined;
    });
    if (exported === undefined) return;
    if (exported) {
      try {
        await nativeBridge.copyPng(exported.base64);
        showToast('已复制图片');
      } catch (err) {
        showToast(formatQuickInkError(err, '无法复制图片，重试一次'), 2400);
        return;
      }
    }
    exitScreenAnnotation();
  }, [exitScreenAnnotation, exportCurrentPng, showToast]);

  const copyCanvasPng = useCallback(
    async (opts?: {
      background?: 'transparent' | 'paper';
      clearAfter?: boolean;
      hideAfter?: boolean;
    }) => {
      const engine = engineRef.current;
      if (!engine) return false;
      const exported = await exportCurrentPng(opts?.background).catch(
        (err: unknown) => {
          showToast(formatQuickInkError(err, '无法导出图片，重试一次'), 2400);
          return undefined;
        },
      );
      if (exported === undefined) return false;
      if (!exported) {
        showToast('画布为空');
        return false;
      }
      try {
        await nativeBridge.copyPng(exported.base64);
        setCopiedFlash(true);
        window.setTimeout(() => setCopiedFlash(false), 900);
        if (opts?.clearAfter) clearCanvas({ silent: true });
        if (opts?.hideAfter && nativeBridge.isNative) {
          await nativeBridge.hideWindow();
        } else {
          showToast(opts?.clearAfter ? '已复制并清空' : '已复制图片');
        }
        return true;
      } catch (err) {
        showToast(formatQuickInkError(err, '无法复制图片，重试一次'), 2400);
        return false;
      }
    },
    [clearCanvas, exportCurrentPng, showToast],
  );

  const runOcrCopy = useCallback(
    async (hideAfter: boolean) => {
      const engine = engineRef.current;
      if (!engine) return;
      const strokes = engine.getDocument().pages[0]?.strokes ?? [];
      if (strokes.length === 0) {
        showToast('画布为空');
        return;
      }
      const png = exportStrokesToOcrPng(strokes);
      if (!png) return;
      showToast('识别中…', 4000);
      try {
        const result = await nativeBridge.runOcr(png.base64);
        const text = result.text.trim();
        if (!text) {
          showToast('未识别到文字');
          return;
        }
        await nativeBridge.copyText(text);
        if (hideAfter && nativeBridge.isNative) {
          await nativeBridge.hideWindow();
        } else {
          showToast(`已复制：${text.replace(/\s+/g, ' ')}`, 2200);
        }
      } catch (err) {
        showToast(formatQuickInkError(err, '无法识别手写文字，重试一次'), 2600);
      }
    },
    [showToast],
  );

  const saveCanvasPng = useCallback(async () => {
    const engine = engineRef.current;
    if (!engine) return;
    const exported = await exportCurrentPng().catch((err: unknown) => {
      showToast(formatQuickInkError(err, '无法导出图片，重试一次'), 2400);
      return undefined;
    });
    if (exported === undefined) return;
    if (!exported) {
      showToast('画布为空');
      return;
    }
    try {
      await nativeBridge.savePng(exported.base64);
      showToast(nativeBridge.isNative ? '已保存 PNG 到桌面' : '已下载 PNG');
    } catch (err) {
      showToast(
        formatQuickInkError(err, '无法保存 PNG，检查桌面权限后重试'),
        2400,
      );
    }
  }, [exportCurrentPng, showToast]);

  const cyclePaper = useCallback(() => {
    const idx = PAPER_ORDER.indexOf(configRef.current.paper);
    const nextPaper = PAPER_ORDER[(idx + 1) % PAPER_ORDER.length];
    engineRef.current?.setPaper(nextPaper);
    persistConfig({ ...configRef.current, paper: nextPaper });
    showToast(`纸面：${PAPER_LABELS[nextPaper]}`, 1200);
  }, [persistConfig, showToast]);

  const executeAction = useCallback(
    (actionId: QuickInkActionId) => {
      setRadialMenu(null);
      const engine = engineRef.current;
      switch (actionId) {
        case 'copy-image-hide':
          void copyCanvasPng({ hideAfter: true });
          break;
        case 'copy-image':
          void copyCanvasPng({ hideAfter: false });
          break;
        case 'copy-image-clear-hide':
          void copyCanvasPng({ clearAfter: true, hideAfter: true });
          break;
        case 'copy-image-transparent':
          void copyCanvasPng({ background: 'transparent', hideAfter: true });
          break;
        case 'ocr-copy':
          void runOcrCopy(false);
          break;
        case 'ocr-copy-hide':
          void runOcrCopy(true);
          break;
        case 'save-png':
          void saveCanvasPng();
          break;
        case 'pen-ink':
          engine?.setTool('pen');
          engine?.setColor('ink');
          break;
        case 'pen-blue':
          engine?.setTool('pen');
          engine?.setColor('blue');
          break;
        case 'pen-red':
          engine?.setTool('pen');
          engine?.setColor('accent');
          break;
        case 'pen-highlight':
          engine?.setTool('highlighter');
          engine?.setColor('highlight');
          break;
        case 'eraser':
          engine?.setTool('eraser-stroke');
          break;
        case 'select':
          engine?.setTool('select');
          break;
        case 'undo':
          engine?.undo();
          break;
        case 'redo':
          engine?.redo();
          break;
        case 'clear':
          clearCanvas();
          break;
        case 'toggle-paper':
          cyclePaper();
          break;
        case 'screen-annotate':
          void startScreenAnnotation();
          break;
        case 'toggle-screen-underlay':
          toggleScreenUnderlay();
          break;
        case 'hide':
          void nativeBridge.hideWindow();
          break;
      }
    },
    [
      clearCanvas,
      copyCanvasPng,
      cyclePaper,
      runOcrCopy,
      saveCanvasPng,
      startScreenAnnotation,
      toggleScreenUnderlay,
    ],
  );

  const openRadialAt = useCallback(
    (cssX: number, cssY: number, mode: 'holding' | 'pinned') => {
      const stage = stageRef.current;
      const maxW = stage?.clientWidth || 720;
      const maxH = stage?.clientHeight || 480;
      const outerR = configRef.current.radialSlotCount <= 4 ? 82 : 96;
      const pad = outerR + 8;
      const clampedX = Math.max(pad, Math.min(Math.max(pad, maxW - pad), cssX));
      const clampedY = Math.max(pad, Math.min(Math.max(pad, maxH - pad), cssY));
      setRadialMenu({
        x: clampedX,
        y: clampedY,
        originX: cssX,
        originY: cssY,
        mode,
        hoveredIndex: null,
        openedAt: Date.now(),
      });
    },
    [],
  );

  const handleSecondaryBarrelRef = useRef<
    (ev: {
      phase: 'down' | 'move' | 'up' | 'cancel';
      cssX: number;
      cssY: number;
    }) => void
  >(() => {});

  handleSecondaryBarrelRef.current = ({ phase, cssX, cssY }) => {
    if (settingsOpen) return;
    const count = configRef.current.radialSlotCount;
    const deadzone = count <= 4 ? 20 : 24;
    if (phase === 'down') {
      if (radialMenuRef.current?.mode === 'pinned') {
        setRadialMenu(null);
        return;
      }
      openRadialAt(cssX, cssY, 'holding');
      return;
    }
    const active = radialMenuRef.current;
    if (!active || active.mode !== 'holding') return;
    if (phase === 'move') {
      const idx = sectorIndexFromDelta(
        cssX - active.originX,
        cssY - active.originY,
        count,
        deadzone,
      );
      if (idx !== active.hoveredIndex) {
        setRadialMenu((prev) =>
          prev && prev.mode === 'holding'
            ? { ...prev, hoveredIndex: idx }
            : prev,
        );
      }
      return;
    }
    if (phase === 'cancel') {
      setRadialMenu(null);
      return;
    }
    if (phase === 'up') {
      const finalIdx = sectorIndexFromDelta(
        cssX - active.originX,
        cssY - active.originY,
        count,
        deadzone,
      );
      const pickIdx = finalIdx ?? active.hoveredIndex;
      if (pickIdx !== null) {
        const actionId = configRef.current.radialSlots[pickIdx];
        setRadialMenu(null);
        if (actionId) executeAction(actionId);
      } else if (Date.now() - active.openedAt < 420) {
        setRadialMenu((prev) =>
          prev ? { ...prev, mode: 'pinned', hoveredIndex: null } : null,
        );
      } else {
        setRadialMenu(null);
      }
    }
  };

  // Native settings and the hidden menu-bar app don't need a canvas backing store.
  // Each successful capture starts a fresh document, retaining the selected brush.
  useLayoutEffect(() => {
    const stageEl = stageRef.current;
    if (!stageEl) return;
    if (!screenCapture && nativeBridge.isNative) {
      setEngineState(INITIAL_ENGINE_STATE);
      return;
    }
    const width = screenCapture
      ? Math.round(screenCapture.width)
      : Math.max(640, stageEl.clientWidth || 880);
    const height = screenCapture
      ? Math.round(screenCapture.height)
      : Math.max(400, stageEl.clientHeight || 560);

    const engine = new InkEngine(stageEl, {
      theme: resolveTheme(configRef.current.theme),
      defaultPaper: configRef.current.paper,
      penOnlyMode: 'auto',
      barrelAction: 'eraser',
      requireTipContactForBarrelEraser: true,
      stabilizer: configRef.current.stabilizer,
      canvasLocked: true,
      singlePage: true,
      fitToPage: false,
      fullBleed: true,
      pageWidth: width,
      pageHeight: height,
      initialTool: brushRef.current.tool,
      initialColor: brushRef.current.color,
      initialPenWidth: brushRef.current.penWidth,
      onStateChange: (next) => setEngineState(next),
      onSecondaryBarrel: (ev) => handleSecondaryBarrelRef.current(ev),
    });

    engineRef.current = engine;
    if (pendingRestoreDocRef.current) {
      engine.loadDocument(pendingRestoreDocRef.current);
      pendingRestoreDocRef.current = null;
    }
    setEngineState(engine.getState());

    return () => {
      const { tool, color, penWidth } = engine.getState();
      brushRef.current = { tool, color, penWidth };
      engine.destroy();
      engineRef.current = null;
      clearImageCache();
    };
  }, [screenCapture]);

  const pasteTextToCanvas = useCallback((rawText: string, rawHtml?: string) => {
    const engine = engineRef.current;
    if (!engine) return false;
    const cleaned = extractReadableTextFromClipboard(rawText, rawHtml);
    if (!cleaned) return false;
    const pos = hasPointerPosRef.current ? lastPointerRef.current : undefined;
    const capture = screenCaptureRef.current;
    const safeTop = capture ? Math.max(0, capture.topInset ?? 0) + 60 : 16;
    const item = engine.addText(cleaned, {
      ...(pos ? { cssX: pos.x, cssY: pos.y } : {}),
      safeTop,
    });
    if (!item) return false;
    return true;
  }, []);

  const pasteImageToCanvas = useCallback(
    (src: string, width: number, height: number) => {
      const engine = engineRef.current;
      if (!engine) return false;
      const pos = hasPointerPosRef.current ? lastPointerRef.current : undefined;
      const capture = screenCaptureRef.current;
      const safeTop = capture ? Math.max(0, capture.topInset ?? 0) + 60 : 16;
      const item = engine.addImage(
        { src, width, height },
        {
          ...(pos ? { cssX: pos.x, cssY: pos.y } : {}),
          safeTop,
          selectAfter: true,
        },
      );
      return Boolean(item);
    },
    [],
  );

  const pasteFromClipboard = useCallback(async () => {
    try {
      const { imageDataUrl, imageWidth, imageHeight, text, html } =
        await nativeBridge.readClipboardPayload();
      if (
        imageDataUrl &&
        pasteImageToCanvas(
          imageDataUrl,
          imageWidth > 0 ? imageWidth : 400,
          imageHeight > 0 ? imageHeight : 300,
        )
      ) {
        return;
      }
      if (!pasteTextToCanvas(text, html)) {
        showToast('剪贴板无图片或文字');
      }
    } catch (err) {
      showToast(formatQuickInkError(err, '无法读取剪贴板，重新复制后重试'));
    }
  }, [pasteImageToCanvas, pasteTextToCanvas, showToast]);

  // Track pointer position & Tab-key radial ring + keyboard shortcuts
  useEffect(() => {
    const stage = stageRef.current;
    const onPointerMove = (e: PointerEvent) => {
      if (!stage) return;
      const rect = stage.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      lastPointerRef.current = { x, y };
      hasPointerPosRef.current =
        x >= 0 && y >= 0 && x <= rect.width && y <= rect.height;
      const active = radialMenuRef.current;
      if (active && active.mode === 'holding') {
        const count = configRef.current.radialSlotCount;
        const deadzone = count <= 4 ? 20 : 24;
        const idx = sectorIndexFromDelta(
          x - active.originX,
          y - active.originY,
          count,
          deadzone,
        );
        if (idx !== active.hoveredIndex) {
          setRadialMenu((prev) =>
            prev && prev.mode === 'holding'
              ? { ...prev, hoveredIndex: idx }
              : prev,
          );
        }
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (settingsOpen) return;
      if (e.key === 'Escape') {
        if (radialMenuRef.current) {
          e.preventDefault();
          setRadialMenu(null);
          return;
        }
        if ((engineRef.current?.getState().selectionCount ?? 0) > 0) {
          e.preventDefault();
          engineRef.current?.clearSelection();
          return;
        }
        if (screenCaptureRef.current) {
          e.preventDefault();
          void finishScreenAnnotationToClipboard();
          return;
        }
        e.preventDefault();
        void nativeBridge.hideWindow();
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        if (e.repeat) return;
        if (radialMenuRef.current?.mode === 'pinned') {
          setRadialMenu(null);
        } else {
          openRadialAt(
            lastPointerRef.current.x,
            lastPointerRef.current.y,
            'holding',
          );
        }
        return;
      }
      if ((e.metaKey || e.ctrlKey) && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === 'z' && !e.shiftKey) {
          e.preventDefault();
          engineRef.current?.undo();
        } else if ((k === 'z' && e.shiftKey) || k === 'y') {
          e.preventDefault();
          engineRef.current?.redo();
        } else if (k === 'c') {
          e.preventDefault();
          void copyCanvasPng({ hideAfter: false });
        } else if (k === 'd') {
          if ((engineRef.current?.getState().selectionCount ?? 0) > 0) {
            e.preventDefault();
            engineRef.current?.duplicateSelected();
          }
        } else if (k === 'v') {
          const target = e.target as HTMLElement | null;
          if (
            target &&
            (target.tagName === 'INPUT' ||
              target.tagName === 'TEXTAREA' ||
              target.isContentEditable)
          ) {
            return;
          }
          if (nativeBridge.isNative) {
            const stamp = Date.now();
            window.setTimeout(() => {
              if (lastPasteAtRef.current < stamp) {
                void pasteFromClipboard();
              }
            }, 50);
          }
        } else if (k === ',') {
          e.preventDefault();
          setSettingsOpen(true);
        }
        return;
      }
      if (!e.metaKey && !e.ctrlKey && !e.altKey) {
        if (
          (e.key === 'Backspace' || e.key === 'Delete') &&
          (engineRef.current?.getState().selectionCount ?? 0) > 0
        ) {
          e.preventDefault();
          engineRef.current?.deleteSelected();
          return;
        }
        const k = e.key.toLowerCase();
        if (k === '1') executeAction('pen-ink');
        else if (k === '2') executeAction('pen-blue');
        else if (k === '3') executeAction('pen-red');
        else if (k === '4') executeAction('pen-highlight');
        else if (k === 'e') executeAction('eraser');
        else if (k === 'v') executeAction('select');
        else if (
          (k === '=' || k === '+') &&
          (engineRef.current?.getState().selectionCount ?? 0) > 0
        ) {
          e.preventDefault();
          engineRef.current?.scaleSelected(1.16);
        } else if (
          (k === '-' || k === '_') &&
          (engineRef.current?.getState().selectionCount ?? 0) > 0
        ) {
          e.preventDefault();
          engineRef.current?.scaleSelected(0.86);
        } else if ((k === 'h' || k === 'o') && screenCaptureRef.current)
          toggleScreenUnderlay();
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      const active = radialMenuRef.current;
      if (!active || active.mode !== 'holding') return;
      e.preventDefault();
      if (active.hoveredIndex !== null) {
        const actionId = configRef.current.radialSlots[active.hoveredIndex];
        if (actionId) executeAction(actionId);
        else setRadialMenu(null);
      } else if (Date.now() - active.openedAt < 380) {
        setRadialMenu((prev) =>
          prev ? { ...prev, mode: 'pinned', hoveredIndex: null } : null,
        );
      } else {
        setRadialMenu(null);
      }
    };

    const onPaste = (e: ClipboardEvent) => {
      if (settingsOpen) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return;
      }
      const imageBlob = extractImageBlobFromClipboardEvent(e);
      if (imageBlob) {
        e.preventDefault();
        lastPasteAtRef.current = Date.now();
        void readImageBlob(imageBlob).then((decoded) => {
          if (decoded) {
            pasteImageToCanvas(decoded.src, decoded.width, decoded.height);
          } else {
            showToast('不支持此图片格式，改用 PNG、JPEG、WebP 或 GIF');
          }
        });
        return;
      }
      const text = e.clipboardData?.getData('text/plain') ?? '';
      const html = e.clipboardData?.getData('text/html') ?? '';
      if (!text && !html) return;
      lastPasteAtRef.current = Date.now();
      if (pasteTextToCanvas(text, html)) {
        e.preventDefault();
      }
    };

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('paste', onPaste);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('paste', onPaste);
    };
  }, [
    copyCanvasPng,
    executeAction,
    finishScreenAnnotationToClipboard,
    openRadialAt,
    pasteFromClipboard,
    pasteImageToCanvas,
    pasteTextToCanvas,
    settingsOpen,
    showToast,
    toggleScreenUnderlay,
  ]);

  const radialItems: RadialMenuItem[] = useMemo(() => {
    const slots = config.radialSlots.slice(0, config.radialSlotCount);
    const hasStrokes = engineState.totalStrokes > 0;
    const hasContent =
      hasStrokes || engineState.totalTexts > 0 || engineState.totalImages > 0;
    const isUnderlayVisible = Boolean(
      screenCapture && boardOpacityMode === 'semi',
    );
    const canExport = hasContent || isUnderlayVisible;
    const isEraser =
      engineState.tool === 'eraser-stroke' ||
      engineState.tool === 'eraser-split';
    const showSlotLabel = config.radialSlotCount <= 4;

    return slots.map((id) => {
      const meta = ACTION_META_MAP.get(id);
      const swatch =
        resolvedTheme === 'dark' ? meta?.swatchDark : meta?.swatchLight;
      const disabled =
        (id === 'undo' && !engineState.canUndo) ||
        (id === 'redo' && !engineState.canRedo) ||
        (id === 'toggle-screen-underlay' && !screenCapture) ||
        (id === 'clear' && !hasContent) ||
        ((id === 'ocr-copy' || id === 'ocr-copy-hide') && !hasStrokes) ||
        ((id === 'copy-image' ||
          id === 'copy-image-hide' ||
          id === 'copy-image-clear-hide' ||
          id === 'copy-image-transparent' ||
          id === 'save-png') &&
          !canExport);

      const active =
        (id === 'eraser' && isEraser) ||
        (id === 'select' && engineState.tool === 'select') ||
        (id === 'pen-ink' &&
          engineState.tool === 'pen' &&
          engineState.color === 'ink') ||
        (id === 'pen-blue' &&
          engineState.tool === 'pen' &&
          engineState.color === 'blue') ||
        (id === 'pen-red' &&
          engineState.tool === 'pen' &&
          engineState.color === 'accent') ||
        (id === 'pen-highlight' && engineState.tool === 'highlighter') ||
        (id === 'screen-annotate' && Boolean(screenCapture)) ||
        (id === 'toggle-screen-underlay' &&
          Boolean(screenCapture && !isUnderlayVisible));

      return {
        id,
        label: meta?.shortLabel ?? id,
        swatch,
        isHighlighter: meta?.isHighlighter,
        icon: renderQuickInkActionIcon(id, swatch ? 11 : 15),
        disabled,
        active,
        tone: meta?.tone,
        showSlotLabel,
      };
    });
  }, [
    config.radialSlotCount,
    config.radialSlots,
    engineState,
    resolvedTheme,
    screenCapture,
    boardOpacityMode,
  ]);

  const isEraserActive =
    engineState.tool === 'eraser-stroke' || engineState.tool === 'eraser-split';
  const isSelectActive = engineState.tool === 'select';
  const hasStrokes = engineState.totalStrokes > 0;
  const hasContent =
    hasStrokes || engineState.totalTexts > 0 || engineState.totalImages > 0;
  useEffect(() => {
    if (!screenCapture || !nativeBridge.isNative) return;
    void nativeBridge.setHasContent(hasContent).catch(() => {});
  }, [hasContent, screenCapture]);
  const underlayOpacity =
    boardOpacityMode === 'semi' ? SEMI_CANVAS_UNDERLAY_OPACITY : 0;
  const isUnderlayVisible = Boolean(screenCapture && underlayOpacity > 0);
  const canExport = hasContent || isUnderlayVisible;
  const isSemiMode = boardOpacityMode === 'semi';
  const isOpaqueMode = boardOpacityMode === 'opaque';

  const closeSettings = useCallback(() => {
    setSettingsOpen(false);
    if (settingsOnlyRef.current && !screenCaptureRef.current) {
      settingsOnlyRef.current = false;
      setSettingsOnly(false);
      void nativeBridge.hideWindow().catch(() => {});
    }
  }, []);

  return (
    <div
      className={`qi-shell ${screenCapture ? 'is-screen-mode' : ''} ${settingsOnly && !screenCapture ? 'is-settings-only' : ''}`}
      data-theme={resolvedTheme}
      data-screen-mode={screenCapture ? 'true' : 'false'}
      style={
        screenCapture
          ? ({
              '--qi-top-inset': `${Math.max(0, screenCapture.topInset ?? 0)}px`,
            } as CSSProperties)
          : undefined
      }
    >
      <header className="qi-topbar">
        <div className="qi-topbar-left">
          <span className="qi-brand">QuickInk</span>
        </div>

        <div className="qi-topbar-right">
          <div className="qi-pen-group" role="group" aria-label="绘图工具">
            {PEN_SWATCHES.map((swatch) => {
              const active =
                engineState.tool === swatch.tool &&
                engineState.color === swatch.color;
              return (
                <button
                  key={swatch.id}
                  type="button"
                  aria-label={swatch.label}
                  title={`${swatch.label}（${swatch.shortcut}）`}
                  aria-pressed={active}
                  className={`qi-pen-btn ${active ? 'is-active' : ''}`}
                  onClick={() => executeAction(swatch.id)}
                >
                  <span
                    className="qi-pen-dot"
                    style={{
                      backgroundColor:
                        resolvedTheme === 'dark' ? swatch.dark : swatch.light,
                    }}
                  />
                </button>
              );
            })}
            <button
              type="button"
              aria-label="橡皮"
              title="橡皮（E）"
              aria-pressed={isEraserActive}
              className={`qi-icon-btn ${isEraserActive ? 'is-active' : ''}`}
              onClick={() => executeAction('eraser')}
            >
              <Eraser size={14} />
            </button>
            <button
              type="button"
              aria-label="框选"
              aria-pressed={isSelectActive}
              title="框选（V）"
              className={`qi-icon-btn ${isSelectActive ? 'is-active' : ''}`}
              onClick={() => executeAction('select')}
            >
              <BoxSelect size={14} />
            </button>
          </div>

          <span className="qi-divider" aria-hidden="true" />

          <button
            type="button"
            className="qi-icon-btn"
            aria-label={`切换纸面（当前：${PAPER_LABELS[config.paper]}）`}
            title={`切换纸面：${PAPER_LABELS[config.paper]}`}
            onClick={cyclePaper}
          >
            <Grid size={14} />
          </button>

          <button
            type="button"
            className={`qi-icon-btn ${screenCapture ? 'is-active' : ''}`}
            aria-label={screenCapture ? '重新截取屏幕' : '屏幕批注'}
            title={screenCapture ? '重新截取屏幕' : '屏幕批注'}
            onClick={() => void startScreenAnnotation()}
          >
            <Monitor size={14} />
          </button>

          {screenCapture ? (
            <div
              className="qi-seg qi-opacity-seg"
              role="group"
              aria-label="画布透明度"
            >
              <button
                type="button"
                className={`qi-seg-btn qi-opacity-btn ${isSemiMode ? 'is-active' : ''}`}
                aria-pressed={isSemiMode}
                title="半透明画布（O / H）"
                onClick={() => setBoardOpacityMode('semi')}
              >
                半透明
              </button>
              <button
                type="button"
                className={`qi-seg-btn qi-opacity-btn ${isOpaqueMode ? 'is-active' : ''}`}
                aria-pressed={isOpaqueMode}
                title="不透明画布（O / H）"
                onClick={() => setBoardOpacityMode('opaque')}
              >
                不透明
              </button>
            </div>
          ) : null}

          <button
            type="button"
            className={`qi-icon-btn ${copiedFlash ? 'is-accent' : ''}`}
            aria-label={copiedFlash ? '已复制图片' : '复制图片'}
            title="复制图片（⌘C）"
            disabled={!canExport}
            onClick={() => void copyCanvasPng({ hideAfter: false })}
          >
            {copiedFlash ? <Check size={14} /> : <Copy size={14} />}
          </button>

          <button
            type="button"
            className="qi-icon-btn"
            aria-label="清空画布"
            title="清空画布"
            disabled={!hasContent}
            onClick={() => clearCanvas()}
          >
            <Trash2 size={14} />
          </button>

          {screenCapture ? (
            <button
              type="button"
              className="qi-icon-btn"
              aria-label="退出屏幕批注"
              title="退出屏幕批注（Esc 复制并退出）"
              onClick={() => exitScreenAnnotation()}
            >
              <X size={14} />
            </button>
          ) : null}

          <button
            type="button"
            className="qi-icon-btn"
            aria-label="设置"
            title="设置（⌘,）"
            onClick={() => setSettingsOpen(true)}
          >
            <Settings size={14} />
          </button>
        </div>
      </header>

      <main
        className="qi-canvas-wrap"
        onContextMenu={(e) => {
          e.preventDefault();
        }}
      >
        <div
          ref={stageRef}
          className="qi-stage"
          data-testid="quick-ink-stage"
        />

        {screenCapture ? (
          <img
            ref={underlayImgRef}
            src={screenCapture.dataUrl}
            alt=""
            aria-hidden="true"
            draggable={false}
            data-testid="quick-ink-screen-underlay"
            data-visible={isUnderlayVisible ? 'true' : 'false'}
            className="qi-screen-underlay"
            style={{ opacity: underlayOpacity }}
          />
        ) : null}

        {engineState.selectionScreenRect && !radialMenu ? (
          <SelectionActionBar
            rect={engineState.selectionScreenRect}
            containerWidth={stageRef.current?.clientWidth || 720}
            containerHeight={stageRef.current?.clientHeight || 480}
            safeTop={
              screenCapture ? Math.max(0, screenCapture.topInset ?? 0) + 58 : 10
            }
            theme={resolvedTheme}
            onScale={(factor) => engineRef.current?.scaleSelected(factor)}
            onRecolor={(color) => engineRef.current?.recolorSelected(color)}
            onDuplicate={() => engineRef.current?.duplicateSelected()}
            onDelete={() => engineRef.current?.deleteSelected()}
          />
        ) : null}

        {radialMenu ? (
          <RadialMenu
            x={radialMenu.x}
            y={radialMenu.y}
            mode={radialMenu.mode}
            hoveredIndex={radialMenu.hoveredIndex}
            items={radialItems}
            outerRadius={config.radialSlotCount <= 4 ? 82 : 96}
            innerRadius={config.radialSlotCount <= 4 ? 28 : 34}
            slotRadius={config.radialSlotCount <= 4 ? 55 : 65}
            deadzoneRadius={config.radialSlotCount <= 4 ? 20 : 24}
            ariaLabel="快捷轮盘"
            closeAriaLabel="关闭快捷轮盘"
            testId="quick-ink-radial-menu"
            onHoverChange={(idx) =>
              setRadialMenu((prev) =>
                prev ? { ...prev, hoveredIndex: idx } : null,
              )
            }
            onSelect={(id) => executeAction(id as QuickInkActionId)}
            onClose={() => setRadialMenu(null)}
          />
        ) : null}

        {toast ? (
          <div className="qi-toast" role="status" aria-live="polite">
            {toast}
          </div>
        ) : null}
      </main>

      {settingsOpen ? (
        <RadialConfigModal
          config={config}
          resolvedTheme={resolvedTheme}
          isNative={nativeBridge.isNative}
          onChange={persistConfig}
          onHotkeyChange={handleHotkeyChange}
          onLaunchAtLoginChange={handleLaunchAtLoginChange}
          onClose={closeSettings}
        />
      ) : null}
    </div>
  );
}
