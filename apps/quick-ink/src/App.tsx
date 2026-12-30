import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import {
  Check,
  Copy,
  Eraser,
  Eye,
  EyeOff,
  Grid,
  Lock,
  Monitor,
  Pin,
  Settings,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import {
  createEmptyInkDocument,
  exportInkDocumentToPng,
  exportStrokesToOcrPng,
  InkEngine,
  type InkColorRole,
  type InkDocumentV1,
  type InkEngineState,
  type InkPaperTemplate,
  type InkTheme,
} from '@workbench/ink-kit';
import {
  RadialMenu,
  sectorIndexFromDelta,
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
  NativeTabletStatus,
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
  light: string;
  dark: string;
}[] = [
  {
    id: 'pen-ink',
    color: 'ink',
    tool: 'pen',
    label: '墨黑',
    light: '#23221F',
    dark: '#ECEAE2',
  },
  {
    id: 'pen-blue',
    color: 'blue',
    tool: 'pen',
    label: '推演蓝',
    light: '#1E56A0',
    dark: '#6AA6F8',
  },
  {
    id: 'pen-red',
    color: 'accent',
    tool: 'pen',
    label: '批注红',
    light: '#C44525',
    dark: '#F07855',
  },
  {
    id: 'pen-highlight',
    color: 'highlight',
    tool: 'highlighter',
    label: '荧光笔',
    light: '#EBBD34',
    dark: '#F5C842',
  },
];

const DEFAULT_SCREEN_OPACITY = 0.4;

const INITIAL_ENGINE_STATE: InkEngineState = {
  tool: 'pen',
  color: 'ink',
  penWidth: 3.0,
  paper: 'dot',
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
  const underlayImgRef = useRef<HTMLImageElement | null>(null);
  const savedFloatDocRef = useRef<InkDocumentV1 | null>(null);
  const lastNonZeroOpacityRef = useRef(DEFAULT_SCREEN_OPACITY);
  const capturingRef = useRef(false);
  const lastPointerRef = useRef<{ x: number; y: number }>({ x: 320, y: 240 });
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
  const [radialMenu, setRadialMenu] = useState<RadialState | null>(null);
  const radialMenuRef = useRef(radialMenu);
  radialMenuRef.current = radialMenu;

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [copiedFlash, setCopiedFlash] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [screenCapture, setScreenCapture] =
    useState<ScreenCaptureResult | null>(null);
  const [screenVisible, setScreenVisible] = useState(true);
  const [screenOpacity, setScreenOpacity] = useState(DEFAULT_SCREEN_OPACITY);
  const [scrubbingOpacity, setScrubbingOpacity] = useState(false);
  const screenCaptureRef = useRef(screenCapture);
  screenCaptureRef.current = screenCapture;
  const screenVisibleRef = useRef(screenVisible);
  screenVisibleRef.current = screenVisible;
  const screenOpacityRef = useRef(screenOpacity);
  screenOpacityRef.current = screenOpacity;
  const [tabletStatus, setTabletStatus] = useState<NativeTabletStatus>({
    available: false,
    locked: false,
    backend: null,
    deviceName: null,
    error: null,
  });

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
      if (!alive || configDirtyRef.current) return;
      setConfig(loaded);
      engineRef.current?.setPaper(loaded.paper);
      engineRef.current?.setStabilizer(loaded.stabilizer);
    });
    void nativeBridge.getTabletStatus().then((status) => {
      if (alive) setTabletStatus(status);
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
          showToast(err instanceof Error ? err.message : '快捷键更新失败'),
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
        const status = await nativeBridge.unlockTablet().catch(() => null);
        if (status) setTabletStatus(status);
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
          available: true,
          locked: false,
          backend: null as NativeTabletStatus['backend'],
          deviceName: null,
          error: err instanceof Error ? err.message : '数位板锁区失败',
        }));
      setTabletStatus(status);
      if (status.error) showToast(status.error, 2600);
    },
    [showToast],
  );

  // Sync tablet lock when user toggles settings or auto-lock preference
  useEffect(() => {
    if (!nativeBridge.isNative) return;
    if (settingsOpen || !config.tabletAutoLock) {
      void syncTabletLock(false);
      return;
    }
    const timer = window.setTimeout(() => void syncTabletLock(true), 80);
    return () => window.clearTimeout(timer);
  }, [
    config.tabletAutoLock,
    config.tabletRotation,
    config.tabletAspectLock,
    settingsOpen,
    syncTabletLock,
  ]);

  // Listen to native panel lifecycle events
  useEffect(() => {
    const offShown = nativeBridge.on('panelShown', () => {
      if (configRef.current.tabletAutoLock && !settingsOpen) {
        window.setTimeout(() => void syncTabletLock(true), 60);
      }
    });
    const offHidden = nativeBridge.on('panelHidden', () => {
      setRadialMenu(null);
    });
    const offOpenSettings = nativeBridge.on('openSettings', () => {
      setRadialMenu(null);
      setSettingsOpen(true);
    });
    const offStatus = nativeBridge.on('tabletStatus', (payload) => {
      if (payload && typeof payload === 'object') {
        setTabletStatus(payload as NativeTabletStatus);
      }
    });
    const onResize = () => {
      if (configRef.current.tabletAutoLock && !settingsOpen) {
        void syncTabletLock(true);
      }
    };
    window.addEventListener('resize', onResize);
    return () => {
      offShown();
      offHidden();
      offOpenSettings();
      offStatus();
      window.removeEventListener('resize', onResize);
    };
  }, [settingsOpen, syncTabletLock]);

  const clearCanvas = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const capture = screenCaptureRef.current;
    const width = capture
      ? Math.max(320, Math.round(capture.width))
      : Math.max(640, stageRef.current?.clientWidth || 880);
    const height = capture
      ? Math.max(240, Math.round(capture.height))
      : Math.max(400, stageRef.current?.clientHeight || 560);
    engine.loadDocument(
      createEmptyInkDocument(configRef.current.paper, { width, height }),
    );
  }, []);

  const exportCurrentPng = useCallback(
    async (backgroundOverride?: 'transparent' | 'paper') => {
      const engine = engineRef.current;
      if (!engine) return null;
      const doc = engine.getDocument();
      const background = backgroundOverride ?? configRef.current.copyBackground;
      const capture = screenCaptureRef.current;
      const visible = screenVisibleRef.current;
      const opacity = screenOpacityRef.current;

      if (capture && visible && opacity > 0) {
        return exportScreenCompositeToPng(doc, {
          theme: resolvedThemeRef.current,
          background,
          capture,
          opacity,
          image: underlayImgRef.current,
        });
      }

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
    try {
      const capture = await nativeBridge.captureScreen();
      const engine = engineRef.current;
      if (engine && !screenCaptureRef.current) {
        savedFloatDocRef.current = engine.getDocument();
      }
      lastNonZeroOpacityRef.current = DEFAULT_SCREEN_OPACITY;
      setScreenCapture(capture);
      setScreenVisible(true);
      setScreenOpacity(DEFAULT_SCREEN_OPACITY);
      setScrubbingOpacity(false);
      if (engine) {
        engine.loadDocument(
          createEmptyInkDocument(configRef.current.paper, {
            width: Math.max(320, Math.round(capture.width)),
            height: Math.max(240, Math.round(capture.height)),
          }),
        );
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : '屏幕截取失败', 3200);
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
    if (screenVisibleRef.current && screenOpacityRef.current > 0) {
      setScreenVisible(false);
      return;
    }
    if (screenOpacityRef.current <= 0) {
      const restored =
        lastNonZeroOpacityRef.current > 0
          ? lastNonZeroOpacityRef.current
          : DEFAULT_SCREEN_OPACITY;
      setScreenOpacity(restored);
    }
    setScreenVisible(true);
  }, []);

  const handleScreenOpacityChange = useCallback((value: number) => {
    const clamped = Math.max(0, Math.min(1, value));
    if (clamped > 0) {
      lastNonZeroOpacityRef.current = clamped;
      setScreenOpacity(clamped);
      setScreenVisible(true);
    } else {
      setScreenOpacity(0);
      setScreenVisible(false);
    }
  }, []);

  const exitScreenAnnotation = useCallback(() => {
    if (!screenCaptureRef.current) return;
    setRadialMenu(null);
    setScreenCapture(null);
    setScreenVisible(true);
    setScreenOpacity(DEFAULT_SCREEN_OPACITY);
    setScrubbingOpacity(false);
    const engine = engineRef.current;
    if (engine) {
      const saved = savedFloatDocRef.current;
      savedFloatDocRef.current = null;
      engine.loadDocument(saved);
    }
    void nativeBridge.exitScreenMode().catch(() => {});
  }, []);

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
          showToast(err instanceof Error ? err.message : '导出失败', 2400);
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
        if (opts?.clearAfter) clearCanvas();
        if (opts?.hideAfter && nativeBridge.isNative) {
          await nativeBridge.hideWindow();
        } else {
          showToast(opts?.clearAfter ? '已复制并清空' : '已复制图片');
        }
        return true;
      } catch (err) {
        showToast(err instanceof Error ? err.message : '复制失败', 2400);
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
          const preview = text.length > 18 ? `${text.slice(0, 18)}…` : text;
          showToast(`已复制：${preview}`, 2200);
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : '手写识别失败', 2600);
      }
    },
    [showToast],
  );

  const saveCanvasPng = useCallback(async () => {
    const engine = engineRef.current;
    if (!engine) return;
    const exported = await exportCurrentPng().catch((err: unknown) => {
      showToast(err instanceof Error ? err.message : '导出失败', 2400);
      return undefined;
    });
    if (exported === undefined) return;
    if (!exported) {
      showToast('画布为空');
      return;
    }
    try {
      await nativeBridge.savePng(exported.base64);
      showToast('已保存 PNG 到桌面');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '保存失败', 2400);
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
        case 'toggle-tablet-lock': {
          const next = !configRef.current.tabletAutoLock;
          persistConfig({ ...configRef.current, tabletAutoLock: next });
          void syncTabletLock(next);
          break;
        }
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
      persistConfig,
      runOcrCopy,
      saveCanvasPng,
      startScreenAnnotation,
      syncTabletLock,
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
        if (actionId) executeAction(actionId);
        else setRadialMenu(null);
      } else if (Date.now() - active.openedAt < 420) {
        setRadialMenu((prev) =>
          prev ? { ...prev, mode: 'pinned', hoveredIndex: null } : null,
        );
      } else {
        setRadialMenu(null);
      }
    }
  };

  // Mount shared InkEngine once
  useEffect(() => {
    const stageEl = stageRef.current;
    if (!stageEl) return;
    const width = Math.max(640, stageEl.clientWidth || 880);
    const height = Math.max(400, stageEl.clientHeight || 560);

    const engine = new InkEngine(stageEl, {
      theme: resolveTheme(configRef.current.theme),
      defaultPaper: configRef.current.paper,
      penOnlyMode: 'auto',
      barrelAction: 'eraser',
      stabilizer: configRef.current.stabilizer,
      canvasLocked: true,
      singlePage: true,
      fitToPage: false,
      fullBleed: true,
      pageWidth: width,
      pageHeight: height,
      initialPenWidth: 3.0,
      onStateChange: (next) => setEngineState(next),
      onSecondaryBarrel: (ev) => handleSecondaryBarrelRef.current(ev),
    });

    engineRef.current = engine;
    setEngineState(engine.getState());

    return () => {
      engine.destroy();
      engineRef.current = null;
    };
  }, []);

  // Track pointer position & Tab-key radial ring + keyboard shortcuts
  useEffect(() => {
    const stage = stageRef.current;
    const onPointerMove = (e: PointerEvent) => {
      if (!stage) return;
      const rect = stage.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      lastPointerRef.current = { x, y };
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
        if (screenCaptureRef.current) {
          e.preventDefault();
          exitScreenAnnotation();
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
        } else if (k === ',') {
          e.preventDefault();
          setSettingsOpen(true);
        }
        return;
      }
      if (!e.metaKey && !e.ctrlKey && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === '1') executeAction('pen-ink');
        else if (k === '2') executeAction('pen-blue');
        else if (k === '3') executeAction('pen-red');
        else if (k === '4') executeAction('pen-highlight');
        else if (k === 'e') executeAction('eraser');
        else if (k === 'h' && screenCaptureRef.current) toggleScreenUnderlay();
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

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [
    copyCanvasPng,
    executeAction,
    exitScreenAnnotation,
    openRadialAt,
    settingsOpen,
    toggleScreenUnderlay,
  ]);

  const radialItems: RadialMenuItem[] = useMemo(() => {
    const slots = config.radialSlots.slice(0, config.radialSlotCount);
    const hasStrokes = engineState.totalStrokes > 0;
    const isUnderlayVisible = Boolean(
      screenCapture && screenVisible && screenOpacity > 0,
    );
    const canExport = hasStrokes || isUnderlayVisible;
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
        ((id === 'clear' || id === 'ocr-copy' || id === 'ocr-copy-hide') &&
          !hasStrokes) ||
        ((id === 'copy-image' ||
          id === 'copy-image-hide' ||
          id === 'copy-image-clear-hide' ||
          id === 'copy-image-transparent' ||
          id === 'save-png') &&
          !canExport);

      const active =
        (id === 'eraser' && isEraser) ||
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
        (id === 'toggle-tablet-lock' && tabletStatus.locked) ||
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
    screenOpacity,
    screenVisible,
    tabletStatus.locked,
  ]);

  const isEraserActive =
    engineState.tool === 'eraser-stroke' || engineState.tool === 'eraser-split';
  const hasStrokes = engineState.totalStrokes > 0;
  const isUnderlayVisible = Boolean(
    screenCapture && screenVisible && screenOpacity > 0,
  );
  const canExport = hasStrokes || isUnderlayVisible;
  const effectiveOpacityPct = Math.round(
    (screenVisible ? screenOpacity : 0) * 100,
  );

  return (
    <div
      className={`qi-shell ${screenCapture ? 'is-screen-mode' : ''}`}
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
      <header
        className="qi-topbar"
        onPointerDown={(e) => {
          if (screenCaptureRef.current) return;
          if ((e.target as HTMLElement).closest('button, input')) return;
          nativeBridge.startWindowDrag();
        }}
      >
        <div className="qi-topbar-left">
          <span className="qi-brand">QuickInk</span>
          <button
            type="button"
            className={`qi-lock-pill ${tabletStatus.locked ? 'is-locked' : ''}`}
            title={
              tabletStatus.deviceName
                ? `${tabletStatus.deviceName}（点击切换锁区）`
                : '数位板锁区开关'
            }
            onClick={() => executeAction('toggle-tablet-lock')}
          >
            {tabletStatus.locked ? <Lock size={11} /> : <Unlock size={11} />}
            <span>{tabletStatus.locked ? '已锁区' : config.hotkey.label}</span>
          </button>
        </div>

        <div className="qi-topbar-right">
          <div className="qi-pen-group" role="group" aria-label="画笔颜色">
            {PEN_SWATCHES.map((swatch) => {
              const active =
                engineState.tool === swatch.tool &&
                engineState.color === swatch.color;
              return (
                <button
                  key={swatch.id}
                  type="button"
                  aria-label={swatch.label}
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
              aria-pressed={isEraserActive}
              className={`qi-icon-btn ${isEraserActive ? 'is-active' : ''}`}
              onClick={() => executeAction('eraser')}
            >
              <Eraser size={14} />
            </button>
          </div>

          <span className="qi-divider" aria-hidden="true" />

          <button
            type="button"
            className="qi-icon-btn"
            aria-label={`纸面：${PAPER_LABELS[config.paper]}`}
            title={`纸面：${PAPER_LABELS[config.paper]}`}
            onClick={cyclePaper}
          >
            <Grid size={14} />
          </button>

          <button
            type="button"
            className={`qi-icon-btn ${screenCapture ? 'is-active' : ''}`}
            aria-label="屏幕批注"
            title={screenCapture ? '重新截取屏幕' : '屏幕批注'}
            onClick={() => void startScreenAnnotation()}
          >
            <Monitor size={14} />
          </button>

          {screenCapture ? (
            <div className="qi-screen-controls" role="group" aria-label="底图">
              <button
                type="button"
                className={`qi-icon-btn ${!isUnderlayVisible ? 'is-active' : ''}`}
                aria-label={isUnderlayVisible ? '隐去截图' : '显示截图'}
                aria-pressed={!isUnderlayVisible}
                title={isUnderlayVisible ? '隐去截图 (H)' : '显示截图 (H)'}
                onClick={toggleScreenUnderlay}
              >
                {isUnderlayVisible ? <Eye size={14} /> : <EyeOff size={14} />}
              </button>
              <input
                type="range"
                className="qi-opacity-slider"
                min={0}
                max={1}
                step={0.05}
                value={screenVisible ? screenOpacity : 0}
                aria-label="截图透明度"
                onPointerDown={() => setScrubbingOpacity(true)}
                onPointerUp={() => setScrubbingOpacity(false)}
                onPointerCancel={() => setScrubbingOpacity(false)}
                onBlur={() => setScrubbingOpacity(false)}
                onChange={(e) =>
                  handleScreenOpacityChange(Number(e.target.value))
                }
              />
              <span className="qi-opacity-value" aria-live="off">
                {effectiveOpacityPct}%
              </span>
            </div>
          ) : null}

          <button
            type="button"
            className={`qi-icon-btn ${copiedFlash ? 'is-accent' : ''}`}
            aria-label="复制图片到剪贴板"
            title="复制图片 (⌘C)"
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
            disabled={!hasStrokes}
            onClick={clearCanvas}
          >
            <Trash2 size={14} />
          </button>

          {screenCapture ? (
            <button
              type="button"
              className="qi-icon-btn"
              aria-label="退出屏幕批注"
              title="退出屏幕批注 (Esc)"
              onClick={exitScreenAnnotation}
            >
              <X size={14} />
            </button>
          ) : (
            <button
              type="button"
              className={`qi-icon-btn ${pinned ? 'is-active' : ''}`}
              aria-label={pinned ? '取消置顶锁定' : '保持窗口显示'}
              aria-pressed={pinned}
              title={pinned ? '取消失焦保留' : '失焦时不自动收起'}
              onClick={() => {
                const next = !pinned;
                setPinned(next);
                void nativeBridge.setPinned(next).catch(() => {});
              }}
            >
              <Pin size={14} />
            </button>
          )}

          <button
            type="button"
            className="qi-icon-btn"
            aria-label="设置"
            title="圆环与快捷键设置 (⌘,)"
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
          if (settingsOpen) return;
          const rect = stageRef.current?.getBoundingClientRect();
          if (!rect) return;
          openRadialAt(e.clientX - rect.left, e.clientY - rect.top, 'pinned');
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
            className={`qi-screen-underlay ${scrubbingOpacity ? 'is-scrubbing' : ''}`}
            style={{ opacity: screenVisible ? screenOpacity : 0 }}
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
            ariaLabel="快捷圆环"
            closeAriaLabel="关闭快捷圆环"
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
          onClose={() => setSettingsOpen(false)}
        />
      ) : null}
    </div>
  );
}
