import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Copy, Maximize2, Minimize2, Minus, Plus, RotateCcw, Scissors, X } from "lucide-react";
import { useDialogFocus } from "@/design-system";
import type { InkPortraitRotation, InkSheetMode, InkTabletOrientation } from "@/practice/ink";
import {
  applyScreenOffset,
  computeNotchOffsetCandidate,
  type OtdRect,
  type PhysicalSheetLayout,
  type TabletAreaLockController,
} from "@/tablet";

const OTD_PRESETS: Array<{ label: string; value: number }> = [
  { label: "自动", value: 0 },
  { label: 'Air 13.6"', value: 5.06 },
  { label: 'Pro 14"', value: 5.01 },
  { label: "外接 4K", value: 4.3 },
];

export interface TabletSettingsPopoverProps {
  open: boolean;
  onClose: () => void;
  tablet: TabletAreaLockController;
  layout: PhysicalSheetLayout;
  effectiveOtdAutoLock: boolean;
  onToggleOtdAutoLock: () => void;
  onRestoreFull: () => void;
  effectiveOrientation: InkTabletOrientation;
  effectivePortraitRotation: InkPortraitRotation;
  onSelectPlacement: (
    nextOrientation: InkTabletOrientation,
    nextPortraitRotation?: InkPortraitRotation,
  ) => void;
  sheetMode: InkSheetMode;
  onSheetModeChange?: (mode: InkSheetMode) => void;
  otdAspectLock: boolean;
  onToggleOtdAspectLock: () => void;
  secondaryBarrelMode: "radial" | "undo";
  onSecondaryBarrelModeChange: (mode: "radial" | "undo") => void;
  eraserKind: "eraser-stroke" | "eraser-split";
  onToggleEraserKind: () => void;
  zoom: number;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onResetView: () => void;
  safeOffsetY: number;
  onOffsetYChange: (next: number) => void;
  onTabletPxPerMmChange?: (pxPerMm: number) => void;
  remeasureKey: string;
}

export function TabletSettingsPopover({
  open,
  onClose,
  tablet,
  layout,
  effectiveOtdAutoLock,
  onToggleOtdAutoLock,
  onRestoreFull,
  effectiveOrientation,
  effectivePortraitRotation,
  onSelectPlacement,
  sheetMode,
  onSheetModeChange,
  otdAspectLock,
  onToggleOtdAspectLock,
  secondaryBarrelMode,
  onSecondaryBarrelModeChange,
  eraserKind,
  onToggleEraserKind,
  zoom,
  onZoomIn,
  onZoomOut,
  onResetView,
  safeOffsetY,
  onOffsetYChange,
  onTabletPxPerMmChange,
  remeasureKey,
}: TabletSettingsPopoverProps) {
  const [otdRect, setOtdRect] = useState<OtdRect | null>(null);
  const [otdCopied, setOtdCopied] = useState(false);
  const [isBrowserFullscreen, setIsBrowserFullscreen] = useState(false);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const baseId = useId();
  const offsetRangeId = `${baseId}-offset`;
  const calibRangeId = `${baseId}-calib`;
  const calibHintId = `${baseId}-calib-hint`;

  useDialogFocus({
    open,
    containerRef: popoverRef,
    onClose,
    trapFocus: false,
    closeOnEscape: true,
    closeOnOutsidePointerDown: true,
  });

  const computeOtdRect = useCallback(() => {
    const measured = tablet.measureRect();
    if (measured) setOtdRect(measured);
  }, [tablet.measureRect]);

  useEffect(() => {
    if (!open) return;
    computeOtdRect();
    window.addEventListener("resize", computeOtdRect);
    return () => window.removeEventListener("resize", computeOtdRect);
  }, [open, remeasureKey, computeOtdRect]);

  useEffect(() => {
    const onFsChange = () => {
      setIsBrowserFullscreen(Boolean(document.fullscreenElement));
    };
    onFsChange();
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  if (!open) return null;

  const { status: otdStatus, available: otdAvailable, locked: isOtdLocked, syncError } = tablet;
  const otdDisplayRect = applyScreenOffset(otdRect, otdStatus?.screenOffset);
  const activeDisplayHeight =
    layout.activeHostDisplay?.height ?? otdStatus?.display?.height ?? null;
  const notchOffsetCandidate = computeNotchOffsetCandidate(
    activeDisplayHeight,
    window.screen.height,
  );
  const connectionBadge =
    otdStatus?.connectionMode === "bluetooth"
      ? "蓝牙"
      : otdStatus?.connectionMode === "usb"
        ? "USB"
        : null;

  const handleCopyOtdCoords = async () => {
    if (!otdDisplayRect) return;
    const text = `Width: ${otdDisplayRect.width}, Height: ${otdDisplayRect.height}, X: ${otdDisplayRect.centerX}, Y: ${otdDisplayRect.centerY}`;
    try {
      await navigator.clipboard?.writeText(text);
      setOtdCopied(true);
      window.setTimeout(() => setOtdCopied(false), 1600);
    } catch {
      setOtdCopied(false);
    }
  };

  const handleToggleBrowserFullscreen = async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen?.();
      } else {
        await document.documentElement.requestFullscreen?.();
      }
    } catch {
      // Fullscreen API can be unavailable or blocked in headless/sandboxed environments.
    }
  };

  return (
    <div
      ref={popoverRef}
      tabIndex={-1}
      className="pw-ink-otd-popover"
      data-testid="ink-otd-popover"
      role="dialog"
      aria-label="数位板设置"
    >
      <div className="pw-ink-otd-head">
        <div className="pw-ink-otd-title-wrap">
          <strong>数位板设置</strong>
          {otdStatus?.tablet ? (
            <span className="pw-ink-otd-device-tag">
              {otdStatus.tablet}
              {connectionBadge ? ` · ${connectionBadge}` : ""}
            </span>
          ) : null}
        </div>
        <button
          type="button"
          className="pw-ink-hud-btn is-icon"
          onClick={onClose}
          aria-label="关闭数位板设置"
        >
          <X size={13} aria-hidden="true" />
        </button>
      </div>

      <div className={`pw-ink-otd-status ${isOtdLocked ? "is-locked" : ""}`}>
        {isOtdLocked ? (
          <span>
            <span className="pw-otd-dot" aria-hidden="true" />
            已锁定到演草纸
          </span>
        ) : otdAvailable ? (
          <span>已连接 · 未锁定区域</span>
        ) : (
          <div className="pw-ink-otd-unavailable">
            <span>{syncError || "未检测到数位板"}</span>
            <button
              type="button"
              className="pw-ink-hud-btn is-compact"
              onClick={() => void tablet.refresh(true)}
            >
              <RotateCcw size={11} aria-hidden="true" />
              <span>重新检测</span>
            </button>
          </div>
        )}
        {otdAvailable && syncError ? (
          <div className="pw-ink-otd-unavailable">
            <span className="pw-ink-otd-error">{syncError}</span>
            <button
              type="button"
              className="pw-ink-hud-btn is-compact"
              onClick={() => tablet.triggerSync(0)}
            >
              <RotateCcw size={11} aria-hidden="true" />
              <span>重试</span>
            </button>
          </div>
        ) : null}
      </div>

      <div className="pw-ink-otd-section">
        <div className="pw-ink-otd-label">
          <span>摆放方向</span>
        </div>
        <div className="pw-ink-placement-grid" role="group" aria-label="数位板摆放方向">
          <button
            type="button"
            data-testid="ink-placement-landscape"
            aria-pressed={effectiveOrientation === "landscape"}
            className={`pw-ink-placement-card ${
              effectiveOrientation === "landscape" ? "is-active" : ""
            }`}
            onClick={() => onSelectPlacement("landscape")}
          >
            <svg viewBox="0 0 56 38" className="pw-ink-placement-svg" aria-hidden="true">
              <line
                x1="2"
                y1="19"
                x2="9"
                y2="19"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
              />
              <rect
                x="10"
                y="6"
                width="42"
                height="26"
                rx="3.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
              />
              <rect
                x="15"
                y="10"
                width="32"
                height="18"
                rx="1.5"
                fill="currentColor"
                fillOpacity="0.14"
              />
            </svg>
            <strong>横放</strong>
          </button>
          <button
            type="button"
            data-testid="ink-placement-portrait-90"
            aria-pressed={effectiveOrientation === "portrait" && effectivePortraitRotation === 90}
            className={`pw-ink-placement-card ${
              effectiveOrientation === "portrait" && effectivePortraitRotation === 90
                ? "is-active"
                : ""
            }`}
            onClick={() => onSelectPlacement("portrait", 90)}
          >
            <svg viewBox="0 0 56 38" className="pw-ink-placement-svg" aria-hidden="true">
              <line
                x1="28"
                y1="1"
                x2="28"
                y2="6"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
              />
              <rect
                x="18"
                y="7"
                width="20"
                height="28"
                rx="3"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
              />
              <rect
                x="21"
                y="10"
                width="14"
                height="22"
                rx="1.5"
                fill="currentColor"
                fillOpacity="0.14"
              />
            </svg>
            <strong>竖放 · 线朝上</strong>
            <span>90°</span>
          </button>
          <button
            type="button"
            data-testid="ink-placement-portrait-270"
            aria-pressed={effectiveOrientation === "portrait" && effectivePortraitRotation === 270}
            className={`pw-ink-placement-card ${
              effectiveOrientation === "portrait" && effectivePortraitRotation === 270
                ? "is-active"
                : ""
            }`}
            onClick={() => onSelectPlacement("portrait", 270)}
          >
            <svg viewBox="0 0 56 38" className="pw-ink-placement-svg" aria-hidden="true">
              <rect
                x="18"
                y="3"
                width="20"
                height="28"
                rx="3"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
              />
              <rect
                x="21"
                y="6"
                width="14"
                height="22"
                rx="1.5"
                fill="currentColor"
                fillOpacity="0.14"
              />
              <line
                x1="28"
                y1="32"
                x2="28"
                y2="37"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
              />
            </svg>
            <strong>竖放 · 线朝下</strong>
            <span>270°</span>
          </button>
        </div>
      </div>

      <div className="pw-ink-otd-section">
        <div className="pw-ink-otd-label">
          <span>演草纸大小与映射</span>
        </div>
        <div className="pw-ink-otd-actions">
          <button
            type="button"
            aria-pressed={sheetMode === "fit"}
            className={`pw-btn pw-btn-xs ${
              sheetMode === "fit" ? "pw-btn-primary" : "pw-btn-ghost"
            }`}
            onClick={() => onSheetModeChange?.("fit")}
          >
            <span>铺满书写区</span>
          </button>
          <button
            type="button"
            aria-pressed={sheetMode === "physical"}
            className={`pw-btn pw-btn-xs ${
              sheetMode === "physical" ? "pw-btn-primary" : "pw-btn-ghost"
            }`}
            onClick={() => onSheetModeChange?.("physical")}
          >
            <span>1:1 实体尺寸</span>
          </button>
        </div>
        <div className="pw-ink-otd-actions">
          <button
            type="button"
            data-testid="ink-otd-aspect-toggle"
            aria-pressed={otdAspectLock}
            className={`pw-ink-hud-btn is-compact ${otdAspectLock ? "is-active" : ""}`}
            onClick={onToggleOtdAspectLock}
            title="按演草纸长宽比裁剪数位板有效区"
          >
            <span>保持等比映射</span>
          </button>
        </div>
      </div>

      <div className="pw-ink-otd-section">
        <div className="pw-ink-otd-label">
          <span>笔身上侧键</span>
        </div>
        <div className="pw-ink-otd-actions">
          <button
            type="button"
            data-testid="ink-btn2-radial"
            aria-pressed={secondaryBarrelMode === "radial"}
            className={`pw-btn pw-btn-xs ${
              secondaryBarrelMode === "radial" ? "pw-btn-primary" : "pw-btn-ghost"
            }`}
            onClick={() => onSecondaryBarrelModeChange("radial")}
          >
            <span>笔尖快捷轮盘</span>
          </button>
          <button
            type="button"
            data-testid="ink-btn2-undo"
            aria-pressed={secondaryBarrelMode === "undo"}
            className={`pw-btn pw-btn-xs ${
              secondaryBarrelMode === "undo" ? "pw-btn-primary" : "pw-btn-ghost"
            }`}
            onClick={() => onSecondaryBarrelModeChange("undo")}
          >
            <span>撤销</span>
          </button>
        </div>
      </div>

      {otdAvailable || otdStatus?.daemonRunning ? (
        <div className="pw-ink-otd-section">
          <div className="pw-ink-otd-label">
            <span>{otdStatus?.daemonRunning ? "区域锁定与驱动" : "区域锁定"}</span>
          </div>
          <div className="pw-ink-otd-actions">
            {otdAvailable ? (
              <>
                <button
                  type="button"
                  className={`pw-btn pw-btn-xs ${
                    effectiveOtdAutoLock ? "pw-btn-primary" : "pw-btn-ghost"
                  }`}
                  onClick={onToggleOtdAutoLock}
                >
                  <span>{effectiveOtdAutoLock ? "关闭区域锁定（L）" : "开启区域锁定（L）"}</span>
                </button>
                <button
                  type="button"
                  className="pw-btn pw-btn-ghost pw-btn-xs"
                  data-testid="ink-otd-restore-btn"
                  onClick={onRestoreFull}
                >
                  <span>恢复全屏映射</span>
                </button>
              </>
            ) : null}
            {otdStatus?.daemonRunning ? (
              <button
                type="button"
                className="pw-btn pw-btn-ghost pw-btn-xs"
                data-testid="ink-otd-restart-btn"
                aria-disabled={tablet.restarting || undefined}
                aria-busy={tablet.restarting || undefined}
                onClick={() => {
                  if (!tablet.restarting) void tablet.restartDaemon();
                }}
                title="重启数位板驱动并重新对齐屏幕坐标"
              >
                <span className={`wb-btn-label-stack${tablet.restarting ? " is-pending" : ""}`}>
                  <span className="wb-btn-label-idle pw-btn-inline-content">
                    <RotateCcw size={11} aria-hidden="true" />
                    <span>重启驱动</span>
                  </span>
                  {tablet.restarting && <span className="wb-btn-spinner" aria-hidden="true" />}
                </span>
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      <details className="pw-ink-otd-advanced">
        <summary>高级设置与校准</summary>
        <div className="pw-ink-otd-advanced-body">
          <div className="pw-ink-otd-section">
            <div className="pw-ink-otd-label">
              <span>橡皮与画布缩放</span>
            </div>
            <div className="pw-ink-otd-actions">
              <button
                type="button"
                aria-pressed={eraserKind === "eraser-split"}
                className={`pw-ink-hud-btn is-compact ${
                  eraserKind === "eraser-split" ? "is-active" : ""
                }`}
                onClick={onToggleEraserKind}
                title="切换整笔擦除与局部擦除（X）"
              >
                <Scissors size={12} aria-hidden="true" />
                <span>{eraserKind === "eraser-split" ? "局部擦除（X）" : "整笔擦除（X）"}</span>
              </button>
              <button
                type="button"
                className="pw-ink-hud-btn is-icon"
                onClick={onZoomOut}
                title="缩小画布（-）"
                aria-label="缩小画布"
              >
                <Minus size={12} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="pw-ink-hud-btn is-compact pw-ink-zoom-btn"
                onClick={onResetView}
                title="重置缩放和平移（0）"
                aria-label={`重置缩放和平移（当前 ${Math.round(zoom * 100)}%）`}
              >
                <RotateCcw size={11} aria-hidden="true" />
                <span>{Math.round(zoom * 100)}%</span>
              </button>
              <button
                type="button"
                className="pw-ink-hud-btn is-icon"
                onClick={onZoomIn}
                title="放大画布（=）"
                aria-label="放大画布"
              >
                <Plus size={12} aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="pw-ink-otd-section">
            <div className="pw-ink-otd-label">
              <span>映射区域（逻辑像素）</span>
              <button type="button" className="pw-ink-hud-btn is-compact" onClick={computeOtdRect}>
                <RotateCcw size={11} aria-hidden="true" />
                <span>重新测量</span>
              </button>
            </div>
            {otdDisplayRect ? (
              <div className="pw-ink-otd-grid">
                <div>
                  <span>宽度</span>
                  <code>{otdDisplayRect.width}</code>
                </div>
                <div>
                  <span>高度</span>
                  <code>{otdDisplayRect.height}</code>
                </div>
                <div>
                  <span>中心 X</span>
                  <code>{otdDisplayRect.centerX}</code>
                </div>
                <div>
                  <span>中心 Y</span>
                  <code>{otdDisplayRect.centerY}</code>
                </div>
              </div>
            ) : (
              <p className="pw-muted" style={{ margin: 0, fontSize: 12 }}>
                测量纸面坐标中…
              </p>
            )}
            <button
              type="button"
              className="pw-btn pw-btn-ghost pw-btn-xs"
              disabled={!otdDisplayRect}
              onClick={() => void handleCopyOtdCoords()}
            >
              <Copy size={12} aria-hidden="true" />
              <span>{otdCopied ? "已复制映射坐标" : "复制映射坐标"}</span>
            </button>
          </div>

          <div className="pw-ink-otd-section pw-ink-otd-offset">
            <div className="pw-ink-otd-label">
              <label htmlFor={offsetRangeId}>Y 偏移微调（px）</label>
              <code>{safeOffsetY} px</code>
            </div>
            <input
              id={offsetRangeId}
              type="range"
              min={-60}
              max={60}
              step={2}
              value={Math.min(60, Math.max(-60, safeOffsetY))}
              aria-valuetext={`${safeOffsetY} px`}
              onChange={(e) => onOffsetYChange(Number(e.target.value))}
            />
            <div className="pw-ink-otd-presets">
              <button
                type="button"
                aria-pressed={safeOffsetY === 0}
                className={`pw-ink-hud-btn is-compact ${safeOffsetY === 0 ? "is-active" : ""}`}
                onClick={() => onOffsetYChange(0)}
              >
                归零
              </button>
              {notchOffsetCandidate !== null ? (
                <button
                  type="button"
                  aria-pressed={safeOffsetY === notchOffsetCandidate}
                  className={`pw-ink-hud-btn is-compact ${
                    safeOffsetY === notchOffsetCandidate ? "is-active" : ""
                  }`}
                  onClick={() => onOffsetYChange(notchOffsetCandidate)}
                >
                  刘海补偿（{notchOffsetCandidate} px）
                </button>
              ) : null}
            </div>
          </div>

          <div className="pw-ink-otd-section">
            <div className="pw-ink-otd-label">
              <label htmlFor={calibRangeId}>1:1 实体尺寸校准（px/mm）</label>
              <code>
                {layout.isAutoPxPerMm
                  ? `自动 ${layout.effectivePxPerMm.toFixed(2)} px/mm`
                  : `${layout.effectivePxPerMm.toFixed(2)} px/mm`}
              </code>
            </div>
            <input
              id={calibRangeId}
              type="range"
              min={3.0}
              max={7.0}
              step={0.05}
              value={layout.effectivePxPerMm}
              aria-describedby={calibHintId}
              aria-valuetext={`${layout.effectivePxPerMm.toFixed(2)} px/mm`}
              onChange={(e) => onTabletPxPerMmChange?.(Number(e.target.value))}
            />
            <div className="pw-ink-otd-presets">
              {OTD_PRESETS.map((p) => {
                const active =
                  p.value === 0
                    ? layout.isAutoPxPerMm
                    : !layout.isAutoPxPerMm && Math.abs(layout.effectivePxPerMm - p.value) < 0.03;
                return (
                  <button
                    key={p.label}
                    type="button"
                    aria-pressed={active}
                    className={`pw-ink-hud-btn is-compact ${active ? "is-active" : ""}`}
                    onClick={() => onTabletPxPerMmChange?.(p.value)}
                  >
                    {p.value === 0 ? p.label : `${p.label}（${p.value}）`}
                  </button>
                );
              })}
            </div>
            <span id={calibHintId} className="pw-muted pw-ink-otd-hint">
              {`目标 1:1 尺寸：${layout.targetW}×${layout.targetH} px（对应数位板 ${Math.round(layout.tabletWidthMm)}×${Math.round(layout.tabletHeightMm)} mm${layout.activeDisplayPhysical ? `，按屏幕 ${layout.activeDisplayPhysical.mmWidth}×${layout.activeDisplayPhysical.mmHeight} mm 自动计算` : ""}）`}
            </span>
          </div>

          <div className="pw-ink-otd-footer">
            <button
              type="button"
              className="pw-btn pw-btn-primary pw-btn-xs"
              onClick={() => void handleToggleBrowserFullscreen()}
            >
              {isBrowserFullscreen ? (
                <Minimize2 size={12} aria-hidden="true" />
              ) : (
                <Maximize2 size={12} aria-hidden="true" />
              )}
              <span>{isBrowserFullscreen ? "退出浏览器全屏" : "进入浏览器全屏"}</span>
            </button>
          </div>
        </div>
      </details>
    </div>
  );
}
