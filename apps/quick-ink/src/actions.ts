import type {
  HotkeySpec,
  QuickInkActionId,
  QuickInkConfig,
  RadialSlotCount,
} from './types';

export type ActionCategory = 'clipboard' | 'pen' | 'canvas';

export interface QuickInkActionMeta {
  id: QuickInkActionId;
  label: string;
  shortLabel: string;
  category: ActionCategory;
  swatchLight?: string;
  swatchDark?: string;
  isHighlighter?: boolean;
  tone?: 'accent';
}

export const QUICK_INK_ACTIONS: readonly QuickInkActionMeta[] = [
  {
    id: 'copy-image-hide',
    label: '复制图片并收起',
    shortLabel: '复制收起',
    category: 'clipboard',
    tone: 'accent',
  },
  {
    id: 'copy-image',
    label: '复制图片',
    shortLabel: '复制图片',
    category: 'clipboard',
    tone: 'accent',
  },
  {
    id: 'copy-image-clear-hide',
    label: '复制、清空并收起',
    shortLabel: '复制清空',
    category: 'clipboard',
    tone: 'accent',
  },
  {
    id: 'copy-image-transparent',
    label: '复制透明 PNG 并收起',
    shortLabel: '透明 PNG',
    category: 'clipboard',
  },
  {
    id: 'ocr-copy',
    label: '识别文字并复制',
    shortLabel: '识字复制',
    category: 'clipboard',
  },
  {
    id: 'ocr-copy-hide',
    label: '识别复制并收起',
    shortLabel: '识字收起',
    category: 'clipboard',
  },
  {
    id: 'save-png',
    label: '保存 PNG 到桌面',
    shortLabel: '存桌面',
    category: 'clipboard',
  },
  {
    id: 'pen-ink',
    label: '墨黑',
    shortLabel: '墨黑',
    category: 'pen',
    swatchLight: '#23221F',
    swatchDark: '#ECEAE2',
  },
  {
    id: 'pen-blue',
    label: '推演蓝',
    shortLabel: '推演蓝',
    category: 'pen',
    swatchLight: '#1E56A0',
    swatchDark: '#6AA6F8',
  },
  {
    id: 'pen-red',
    label: '批注红',
    shortLabel: '批注红',
    category: 'pen',
    swatchLight: '#C44525',
    swatchDark: '#F07855',
  },
  {
    id: 'pen-highlight',
    label: '荧光笔',
    shortLabel: '荧光笔',
    category: 'pen',
    swatchLight: '#EBBD34',
    swatchDark: '#F5C842',
    isHighlighter: true,
  },
  {
    id: 'eraser',
    label: '橡皮',
    shortLabel: '橡皮',
    category: 'pen',
  },
  {
    id: 'select',
    label: '框选',
    shortLabel: '框选',
    category: 'pen',
  },
  {
    id: 'undo',
    label: '撤销',
    shortLabel: '撤销',
    category: 'canvas',
  },
  {
    id: 'redo',
    label: '重做',
    shortLabel: '重做',
    category: 'canvas',
  },
  {
    id: 'clear',
    label: '清空画布',
    shortLabel: '清空',
    category: 'canvas',
  },
  {
    id: 'toggle-paper',
    label: '切换纸面',
    shortLabel: '换纸面',
    category: 'canvas',
  },
  {
    id: 'screen-annotate',
    label: '屏幕批注',
    shortLabel: '屏幕批注',
    category: 'canvas',
  },
  {
    id: 'toggle-screen-underlay',
    label: '切换画布透明',
    shortLabel: '换透明度',
    category: 'canvas',
  },
  {
    id: 'hide',
    label: '收起画板',
    shortLabel: '收起',
    category: 'canvas',
  },
];

export const ACTION_META_MAP: ReadonlyMap<
  QuickInkActionId,
  QuickInkActionMeta
> = new Map(QUICK_INK_ACTIONS.map((item) => [item.id, item]));

export const DEFAULT_SLOTS_BY_COUNT: Readonly<
  Record<RadialSlotCount, readonly QuickInkActionId[]>
> = {
  4: ['copy-image-hide', 'pen-red', 'eraser', 'select'],
  6: ['copy-image-hide', 'pen-ink', 'pen-blue', 'pen-red', 'eraser', 'select'],
  8: [
    'copy-image-hide',
    'pen-ink',
    'pen-blue',
    'pen-red',
    'pen-highlight',
    'eraser',
    'select',
    'clear',
  ],
};

// Carbon modifier constants: cmdKey=256, shiftKey=512, optionKey=2048, controlKey=4096
export const HOTKEY_PRESETS: readonly HotkeySpec[] = [
  { keyCode: 2, modifiers: 2048, label: '⌥ D' },
  { keyCode: 2, modifiers: 2048 | 4096, label: '⌃⌥ D' },
  { keyCode: 49, modifiers: 2048, label: '⌥ Space' },
  { keyCode: 2, modifiers: 256 | 512, label: '⌘⇧ D' },
  { keyCode: 34, modifiers: 2048, label: '⌥ I' },
  { keyCode: 49, modifiers: 4096 | 512, label: '⌃⇧ Space' },
];

export const DEFAULT_CONFIG: QuickInkConfig = {
  version: 1,
  theme: 'system',
  paper: 'grid',
  stabilizer: 'smooth',
  copyBackground: 'transparent',
  radialSlotCount: 6,
  radialSlots: [...DEFAULT_SLOTS_BY_COUNT[6]],
  hotkey: HOTKEY_PRESETS[0],
  tabletAutoLock: true,
  tabletRotation: 0,
  tabletAspectLock: true,
  launchAtLogin: false,
};

export function resizeRadialSlots(
  current: readonly QuickInkActionId[],
  nextCount: RadialSlotCount,
): QuickInkActionId[] {
  const defaults = DEFAULT_SLOTS_BY_COUNT[nextCount];
  const result: QuickInkActionId[] = [];
  for (let i = 0; i < nextCount; i++) {
    const candidate = current[i];
    if (candidate && ACTION_META_MAP.has(candidate)) {
      result.push(candidate);
    } else {
      result.push(defaults[i]);
    }
  }
  return result;
}

export function normalizeQuickInkConfig(raw: unknown): QuickInkConfig {
  if (!raw || typeof raw !== 'object')
    return { ...DEFAULT_CONFIG, radialSlots: [...DEFAULT_CONFIG.radialSlots] };
  const input = raw as Partial<QuickInkConfig>;
  const slotCount: RadialSlotCount =
    input.radialSlotCount === 4 ||
    input.radialSlotCount === 6 ||
    input.radialSlotCount === 8
      ? input.radialSlotCount
      : DEFAULT_CONFIG.radialSlotCount;

  const rawSlots = Array.isArray(input.radialSlots)
    ? input.radialSlots.filter(
        (id): id is QuickInkActionId =>
          typeof id === 'string' && ACTION_META_MAP.has(id as QuickInkActionId),
      )
    : [];

  const theme =
    input.theme === 'light' ||
    input.theme === 'dark' ||
    input.theme === 'system'
      ? input.theme
      : DEFAULT_CONFIG.theme;
  const paper =
    input.paper === 'dot' ||
    input.paper === 'grid' ||
    input.paper === 'ruled' ||
    input.paper === 'blank'
      ? input.paper
      : DEFAULT_CONFIG.paper;
  const stabilizer =
    input.stabilizer === 'off' ||
    input.stabilizer === 'light' ||
    input.stabilizer === 'smooth'
      ? input.stabilizer
      : DEFAULT_CONFIG.stabilizer;
  const copyBackground =
    input.copyBackground === 'paper' || input.copyBackground === 'transparent'
      ? input.copyBackground
      : DEFAULT_CONFIG.copyBackground;
  const tabletRotation =
    input.tabletRotation === 90 ||
    input.tabletRotation === 270 ||
    input.tabletRotation === 0
      ? input.tabletRotation
      : 0;

  const hotkey: HotkeySpec =
    input.hotkey &&
    typeof input.hotkey.keyCode === 'number' &&
    typeof input.hotkey.modifiers === 'number' &&
    typeof input.hotkey.label === 'string' &&
    input.hotkey.label.trim().length > 0
      ? {
          keyCode: input.hotkey.keyCode,
          modifiers: input.hotkey.modifiers,
          label: input.hotkey.label.trim(),
        }
      : { ...DEFAULT_CONFIG.hotkey };

  return {
    version: 1,
    theme,
    paper,
    stabilizer,
    copyBackground,
    radialSlotCount: slotCount,
    radialSlots: resizeRadialSlots(rawSlots, slotCount),
    hotkey,
    tabletAutoLock: true,
    tabletRotation,
    tabletAspectLock:
      typeof input.tabletAspectLock === 'boolean'
        ? input.tabletAspectLock
        : DEFAULT_CONFIG.tabletAspectLock,
    launchAtLogin:
      typeof input.launchAtLogin === 'boolean'
        ? input.launchAtLogin
        : DEFAULT_CONFIG.launchAtLogin,
  };
}
