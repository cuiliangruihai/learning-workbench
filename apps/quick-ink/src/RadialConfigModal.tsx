import { useEffect, useState, type CSSProperties } from 'react';
import { RotateCcw, X } from 'lucide-react';
import { sectorAngleDeg } from '@workbench/ink-kit/radial';
import {
  ACTION_META_MAP,
  DEFAULT_SLOTS_BY_COUNT,
  HOTKEY_PRESETS,
  QUICK_INK_ACTIONS,
  resizeRadialSlots,
  type ActionCategory,
} from './actions';
import { renderQuickInkActionIcon } from './ActionIcon';
import type {
  HotkeySpec,
  QuickInkActionId,
  QuickInkConfig,
  RadialSlotCount,
} from './types';

const CATEGORY_LABELS: Record<ActionCategory, string> = {
  clipboard: '剪贴板与输出',
  pen: '画笔与橡皮',
  canvas: '画布与窗口',
};

const CODE_TO_CARBON: Record<string, { keyCode: number; label: string }> = {
  Space: { keyCode: 49, label: 'Space' },
  KeyA: { keyCode: 0, label: 'A' },
  KeyS: { keyCode: 1, label: 'S' },
  KeyD: { keyCode: 2, label: 'D' },
  KeyF: { keyCode: 3, label: 'F' },
  KeyH: { keyCode: 4, label: 'H' },
  KeyG: { keyCode: 5, label: 'G' },
  KeyZ: { keyCode: 6, label: 'Z' },
  KeyX: { keyCode: 7, label: 'X' },
  KeyC: { keyCode: 8, label: 'C' },
  KeyV: { keyCode: 9, label: 'V' },
  KeyB: { keyCode: 11, label: 'B' },
  KeyQ: { keyCode: 12, label: 'Q' },
  KeyW: { keyCode: 13, label: 'W' },
  KeyE: { keyCode: 14, label: 'E' },
  KeyR: { keyCode: 15, label: 'R' },
  KeyY: { keyCode: 16, label: 'Y' },
  KeyT: { keyCode: 17, label: 'T' },
  KeyO: { keyCode: 31, label: 'O' },
  KeyU: { keyCode: 32, label: 'U' },
  KeyI: { keyCode: 34, label: 'I' },
  KeyP: { keyCode: 35, label: 'P' },
  KeyL: { keyCode: 37, label: 'L' },
  KeyJ: { keyCode: 38, label: 'J' },
  KeyK: { keyCode: 40, label: 'K' },
  KeyN: { keyCode: 45, label: 'N' },
  KeyM: { keyCode: 46, label: 'M' },
  Digit1: { keyCode: 18, label: '1' },
  Digit2: { keyCode: 19, label: '2' },
  Digit3: { keyCode: 20, label: '3' },
  Digit4: { keyCode: 21, label: '4' },
  Digit5: { keyCode: 23, label: '5' },
  Backquote: { keyCode: 50, label: '`' },
};

export interface RadialConfigModalProps {
  config: QuickInkConfig;
  resolvedTheme: 'light' | 'dark';
  isNative: boolean;
  onChange: (next: QuickInkConfig) => void;
  onHotkeyChange: (hotkey: HotkeySpec) => void;
  onLaunchAtLoginChange: (enabled: boolean) => void;
  onClose: () => void;
}

export function RadialConfigModal({
  config,
  resolvedTheme,
  isNative,
  onChange,
  onHotkeyChange,
  onLaunchAtLoginChange,
  onClose,
}: RadialConfigModalProps) {
  const [tab, setTab] = useState<'radial' | 'general'>('radial');
  const [selectedSlot, setSelectedSlot] = useState<number>(0);
  const [recordingHotkey, setRecordingHotkey] = useState(false);

  useEffect(() => {
    if (selectedSlot >= config.radialSlotCount) {
      setSelectedSlot(0);
    }
  }, [config.radialSlotCount, selectedSlot]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (recordingHotkey) {
        e.preventDefault();
        e.stopPropagation();
        if (e.key === 'Escape') {
          setRecordingHotkey(false);
          return;
        }
        const mapped = CODE_TO_CARBON[e.code];
        if (!mapped) return;
        let modifiers = 0;
        let prefix = '';
        if (e.ctrlKey) {
          modifiers |= 4096;
          prefix += '⌃';
        }
        if (e.altKey) {
          modifiers |= 2048;
          prefix += '⌥';
        }
        if (e.shiftKey) {
          modifiers |= 512;
          prefix += '⇧';
        }
        if (e.metaKey) {
          modifiers |= 256;
          prefix += '⌘';
        }
        if (modifiers === 0) return;
        const spec: HotkeySpec = {
          keyCode: mapped.keyCode,
          modifiers,
          label: `${prefix} ${mapped.label}`,
        };
        setRecordingHotkey(false);
        onHotkeyChange(spec);
        return;
      }
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [recordingHotkey, onClose, onHotkeyChange]);

  const setSlotCount = (count: RadialSlotCount) => {
    const nextSlots = resizeRadialSlots(config.radialSlots, count);
    onChange({ ...config, radialSlotCount: count, radialSlots: nextSlots });
  };

  const assignAction = (actionId: QuickInkActionId) => {
    const nextSlots = [...config.radialSlots];
    nextSlots[selectedSlot] = actionId;
    onChange({ ...config, radialSlots: nextSlots });
  };

  const resetRadial = () => {
    onChange({
      ...config,
      radialSlots: [...DEFAULT_SLOTS_BY_COUNT[config.radialSlotCount]],
    });
  };

  const currentActionId = config.radialSlots[selectedSlot];
  const currentMeta = ACTION_META_MAP.get(currentActionId);
  const previewRadius = 86;
  const previewSlotRadius = 59;
  const previewSize = previewRadius * 2;

  return (
    <div
      className="qi-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="设置"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="qi-modal">
        <div className="qi-modal-head">
          <div className="qi-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'radial'}
              className={`qi-tab ${tab === 'radial' ? 'is-active' : ''}`}
              onClick={() => setTab('radial')}
            >
              快捷圆环
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'general'}
              className={`qi-tab ${tab === 'general' ? 'is-active' : ''}`}
              onClick={() => setTab('general')}
            >
              快捷键与数位板
            </button>
          </div>
          <button
            type="button"
            className="qi-icon-btn"
            aria-label="关闭设置"
            onClick={onClose}
          >
            <X size={15} />
          </button>
        </div>

        {tab === 'radial' ? (
          <div className="qi-modal-body qi-radial-editor">
            <div className="qi-radial-editor-top">
              <div className="qi-seg" role="group" aria-label="圆环槽位数">
                {([4, 6, 8] as const).map((count) => (
                  <button
                    key={count}
                    type="button"
                    className={`qi-seg-btn ${config.radialSlotCount === count ? 'is-active' : ''}`}
                    onClick={() => setSlotCount(count)}
                  >
                    {count} 格
                  </button>
                ))}
              </div>
              <button
                type="button"
                className="qi-text-btn"
                onClick={resetRadial}
                title="恢复默认槽位"
              >
                <RotateCcw size={13} />
                <span>恢复默认</span>
              </button>
            </div>

            <div className="qi-radial-preview-wrap">
              <div
                key={config.radialSlotCount}
                className="qi-radial-preview"
                style={{
                  width: `${previewSize}px`,
                  height: `${previewSize}px`,
                }}
              >
                {config.radialSlots
                  .slice(0, config.radialSlotCount)
                  .map((actionId, idx) => {
                    const meta = ACTION_META_MAP.get(actionId);
                    if (!meta) return null;
                    const deg = sectorAngleDeg(idx, config.radialSlotCount);
                    const rad = (deg * Math.PI) / 180;
                    const x = previewRadius + Math.cos(rad) * previewSlotRadius;
                    const y = previewRadius + Math.sin(rad) * previewSlotRadius;
                    const swatch =
                      resolvedTheme === 'dark'
                        ? meta.swatchDark
                        : meta.swatchLight;
                    const isSelected = selectedSlot === idx;
                    return (
                      <button
                        key={`${idx}-${actionId}`}
                        type="button"
                        data-testid={`radial-editor-slot-${idx}`}
                        className={`qi-preview-slot ${isSelected ? 'is-selected' : ''}`}
                        style={
                          {
                            left: `${x}px`,
                            top: `${y}px`,
                            '--slot-i': idx,
                          } as CSSProperties
                        }
                        title={meta.label}
                        aria-label={`槽位 ${idx + 1}：${meta.label}`}
                        aria-pressed={isSelected}
                        onClick={() => setSelectedSlot(idx)}
                      >
                        {swatch ? (
                          <span
                            className="qi-swatch-dot"
                            style={{ backgroundColor: swatch }}
                          >
                            {renderQuickInkActionIcon(actionId, 11)}
                          </span>
                        ) : (
                          renderQuickInkActionIcon(actionId, 15)
                        )}
                      </button>
                    );
                  })}
                <div className="qi-preview-hub">
                  <span className="qi-preview-hub-index">
                    #{selectedSlot + 1}
                  </span>
                  <span
                    key={`${selectedSlot}-${currentActionId}`}
                    className="qi-preview-hub-name"
                  >
                    {currentMeta?.shortLabel ?? ''}
                  </span>
                </div>
              </div>
            </div>

            <div className="qi-action-groups">
              {(['clipboard', 'pen', 'canvas'] as const).map((cat) => (
                <div key={cat} className="qi-action-group">
                  <div className="qi-group-title">{CATEGORY_LABELS[cat]}</div>
                  <div className="qi-action-chips">
                    {QUICK_INK_ACTIONS.filter((a) => a.category === cat).map(
                      (action) => {
                        const swatch =
                          resolvedTheme === 'dark'
                            ? action.swatchDark
                            : action.swatchLight;
                        const active = currentActionId === action.id;
                        return (
                          <button
                            key={action.id}
                            type="button"
                            data-testid={`action-chip-${action.id}`}
                            className={`qi-chip ${active ? 'is-active' : ''}`}
                            onClick={() => assignAction(action.id)}
                          >
                            {swatch ? (
                              <span
                                className="qi-chip-swatch"
                                style={{ backgroundColor: swatch }}
                              />
                            ) : (
                              renderQuickInkActionIcon(action.id, 13)
                            )}
                            <span>{action.label}</span>
                          </button>
                        );
                      },
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="qi-modal-body qi-general-settings">
            <div className="qi-setting-row">
              <span className="qi-setting-label">全局唤出</span>
              <div className="qi-hotkey-controls">
                <button
                  type="button"
                  className={`qi-hotkey-btn ${recordingHotkey ? 'is-recording' : ''}`}
                  onClick={() => setRecordingHotkey((prev) => !prev)}
                >
                  {recordingHotkey ? '按下组合键…' : config.hotkey.label}
                </button>
                <div className="qi-hotkey-presets">
                  {HOTKEY_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      className={`qi-mini-btn ${
                        config.hotkey.keyCode === preset.keyCode &&
                        config.hotkey.modifiers === preset.modifiers
                          ? 'is-active'
                          : ''
                      }`}
                      onClick={() => {
                        setRecordingHotkey(false);
                        onHotkeyChange(preset);
                      }}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="qi-setting-row">
              <span className="qi-setting-label">复制图片背景</span>
              <div className="qi-seg">
                {(
                  [
                    ['transparent', '透明底'],
                    ['paper', '纸面底'],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    className={`qi-seg-btn ${config.copyBackground === value ? 'is-active' : ''}`}
                    onClick={() =>
                      onChange({ ...config, copyBackground: value })
                    }
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="qi-setting-row">
              <span className="qi-setting-label">外观</span>
              <div className="qi-seg">
                {(
                  [
                    ['system', '跟随系统'],
                    ['light', '浅色'],
                    ['dark', '深色'],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    className={`qi-seg-btn ${config.theme === value ? 'is-active' : ''}`}
                    onClick={() => onChange({ ...config, theme: value })}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="qi-setting-row">
              <span className="qi-setting-label">唤出自动锁区</span>
              <button
                type="button"
                role="switch"
                aria-checked={config.tabletAutoLock}
                className={`qi-switch ${config.tabletAutoLock ? 'is-on' : ''}`}
                onClick={() =>
                  onChange({
                    ...config,
                    tabletAutoLock: !config.tabletAutoLock,
                  })
                }
              >
                <span className="qi-switch-knob" />
              </button>
            </div>

            <div className="qi-setting-row">
              <span className="qi-setting-label">数位板方向</span>
              <div className="qi-seg">
                {(
                  [
                    [0, '横放 0°'],
                    [90, '竖放 90°'],
                    [270, '竖放 270°'],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    className={`qi-seg-btn ${config.tabletRotation === value ? 'is-active' : ''}`}
                    onClick={() =>
                      onChange({ ...config, tabletRotation: value })
                    }
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="qi-setting-row">
              <span className="qi-setting-label">等比映射</span>
              <button
                type="button"
                role="switch"
                aria-checked={config.tabletAspectLock}
                className={`qi-switch ${config.tabletAspectLock ? 'is-on' : ''}`}
                onClick={() =>
                  onChange({
                    ...config,
                    tabletAspectLock: !config.tabletAspectLock,
                  })
                }
              >
                <span className="qi-switch-knob" />
              </button>
            </div>

            {isNative ? (
              <div className="qi-setting-row">
                <span className="qi-setting-label">开机自动启动</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={config.launchAtLogin}
                  className={`qi-switch ${config.launchAtLogin ? 'is-on' : ''}`}
                  onClick={() => onLaunchAtLoginChange(!config.launchAtLogin)}
                >
                  <span className="qi-switch-knob" />
                </button>
              </div>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}
