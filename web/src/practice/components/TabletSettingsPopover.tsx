import { useCallback, useEffect, useState } from "react";
import { Copy, Maximize2, Minimize2, Minus, Plus, RotateCcw, Scissors, X } from "lucide-react";
import type { InkPortraitRotation, InkSheetMode, InkTabletOrientation } from "@/practice/ink";
import {
  applyScreenOffset,
  computeNotchOffsetCandidate,
  type OtdRect,
  type PhysicalSheetLayout,
  type TabletAreaLockController,
} from "@/tablet";

const OTD_PRESETS: Array<{ label: string; value: number }> = [
  { label: "自动识别", value: 0 },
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
      className="pw-ink-otd-popover"
      data-testid="ink-otd-popover"
      role="dialog"
      aria-label="手绘板设置与校准"
    >
      <div className="pw-ink-otd-head">
        <div className="pw-ink-otd-title-wrap">
          <strong>手绘板设置</strong>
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
          aria-label="关闭手绘板设置面板"
        >
          <X size={13} />
        </button>
      </div>

      <div className={`pw-ink-otd-status ${isOtdLocked ? "is-locked" : ""}`}>
        {isOtdLocked ? (
          <span>
            <span className="pw-otd-dot" aria-hidden="true" />
            已锁在演草纸内
          </span>
        ) : otdAvailable ? (
          <span>已连接 · 未锁纸面</span>
        ) : (
          <div className="pw-ink-otd-unavailable">
            <span>{syncError || "未检测到手绘板"}</span>
            <button
              type="button"
              className="pw-ink-hud-btn is-compact"
              onClick={() => void tablet.refresh(true)}
            >
              <RotateCcw size={11} />
              <span>重新检测</span>
            </button>
          </div>
        )}
        {otdAvailable && syncError ? <span className="pw-ink-otd-error">{syncError}</span> : null}
      </div>

      <div className="pw-ink-otd-section">
        <div className="pw-ink-otd-label">
          <span>1. 板子怎么放的？</span>
          <code>
            {effectiveOrientation === "landscape"
              ? "正常横放 (0°)"
              : effectivePortraitRotation === 270
                ? "竖放·线朝下 (270°)"
                : "竖放·线朝上 (90°)"}
          </code>
        </div>
        <div className="pw-ink-placement-grid" role="group" aria-label="手绘板摆放方向">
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
            <strong>正常横放</strong>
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
            <strong>竖放·线朝上</strong>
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
            <strong>竖放·线朝下</strong>
            <span>270°</span>
          </button>
        </div>
      </div>

      <div className="pw-ink-otd-section">
        <div className="pw-ink-otd-label">
          <span>2. 演草纸大小与比例</span>
        </div>
        <div className="pw-ink-otd-actions">
          <button
            type="button"
            className={`pw-btn pw-btn-xs ${
              sheetMode === "fit" ? "pw-btn-primary" : "pw-btn-ghost"
            }`}
            onClick={() => onSheetModeChange?.("fit")}
          >
            <span>铺满书写区</span>
          </button>
          <button
            type="button"
            className={`pw-btn pw-btn-xs ${
              sheetMode === "physical" ? "pw-btn-primary" : "pw-btn-ghost"
            }`}
            onClick={() => onSheetModeChange?.("physical")}
          >
            <span>{layout.isLowDpiDisplay ? "舒适等比纸面" : "1:1 实体尺寸"}</span>
          </button>
        </div>
        <div className="pw-ink-otd-actions">
          <button
            type="button"
            data-testid="ink-otd-aspect-toggle"
            aria-pressed={otdAspectLock}
            className={`pw-ink-hud-btn is-compact ${otdAspectLock ? "is-active" : ""}`}
            onClick={onToggleOtdAspectLock}
            title="按演草纸长宽比自动裁剪手绘板有效区"
          >
            <span>{otdAspectLock ? "✓ 1:1 等比" : "拉伸铺满"}</span>
          </button>
        </div>
      </div>

      <div className="pw-ink-otd-section">
        <div className="pw-ink-otd-label">
          <span>3. 笔身上侧键（点按）</span>
        </div>
        <div className="pw-ink-otd-actions">
          <button
            type="button"
            data-testid="ink-btn2-radial"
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
            className={`pw-btn pw-btn-xs ${
              secondaryBarrelMode === "undo" ? "pw-btn-primary" : "pw-btn-ghost"
            }`}
            onClick={() => onSecondaryBarrelModeChange("undo")}
          >
            <span>一键撤销</span>
          </button>
        </div>
      </div>

      {otdAvailable || otdStatus?.daemonRunning ? (
        <div className="pw-ink-otd-section">
          <div className="pw-ink-otd-label">
            <span>4. 区域锁定与双屏同步</span>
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
                  <span>{effectiveOtdAutoLock ? "暂停锁纸面 (L)" : "开启锁纸面 (L)"}</span>
                </button>
                <button
                  type="button"
                  className="pw-btn pw-btn-ghost pw-btn-xs"
                  data-testid="ink-otd-restore-btn"
                  onClick={onRestoreFull}
                >
                  <span>恢复全屏</span>
                </button>
              </>
            ) : null}
            {otdStatus?.daemonRunning ? (
              <button
                type="button"
                className="pw-btn pw-btn-ghost pw-btn-xs"
                data-testid="ink-otd-restart-btn"
                disabled={tablet.restarting}
                onClick={() => void tablet.restartDaemon()}
                title="重启 OTD 以重新对齐双屏坐标"
              >
                <RotateCcw size={11} />
                <span>{tablet.restarting ? "同步中…" : "同步双屏"}</span>
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      <details className="pw-ink-otd-advanced">
        <summary>高级校准（橡皮 / 缩放 / 坐标 / 比例）</summary>
        <div className="pw-ink-otd-advanced-body">
          <div className="pw-ink-otd-section">
            <div className="pw-ink-otd-label">
              <span>橡皮擦模式与画布缩放</span>
            </div>
            <div className="pw-ink-otd-actions">
              <button
                type="button"
                className={`pw-ink-hud-btn is-compact ${
                  eraserKind === "eraser-split" ? "is-active" : ""
                }`}
                onClick={onToggleEraserKind}
                title="切换整笔擦除 / 局部擦除 (X)"
              >
                <Scissors size={12} />
                <span>{eraserKind === "eraser-split" ? "局部擦除 (X)" : "整笔擦除 (X)"}</span>
              </button>
              <button
                type="button"
                className="pw-ink-hud-btn is-icon"
                onClick={onZoomOut}
                title="缩小画布 (-)"
                aria-label="缩小画布"
              >
                <Minus size={12} />
              </button>
              <button
                type="button"
                className="pw-ink-hud-btn is-compact pw-ink-zoom-btn"
                onClick={onResetView}
                title="重置缩放与平移 (0)"
              >
                <RotateCcw size={11} />
                <span>{Math.round(zoom * 100)}%</span>
              </button>
              <button
                type="button"
                className="pw-ink-hud-btn is-icon"
                onClick={onZoomIn}
                title="放大画布 (=)"
                aria-label="放大画布"
              >
                <Plus size={12} />
              </button>
            </div>
          </div>

          <div className="pw-ink-otd-section">
            <div className="pw-ink-otd-label">
              <span>Display Area（逻辑像素）</span>
              <button type="button" className="pw-ink-hud-btn is-compact" onClick={computeOtdRect}>
                <RotateCcw size={11} />
                <span>刷新</span>
              </button>
            </div>
            {otdDisplayRect ? (
              <div className="pw-ink-otd-grid">
                <div>
                  <span>Width</span>
                  <code>{otdDisplayRect.width}</code>
                </div>
                <div>
                  <span>Height</span>
                  <code>{otdDisplayRect.height}</code>
                </div>
                <div>
                  <span>Center X</span>
                  <code>{otdDisplayRect.centerX}</code>
                </div>
                <div>
                  <span>Center Y</span>
                  <code>{otdDisplayRect.centerY}</code>
                </div>
              </div>
            ) : (
              <p className="pw-muted" style={{ margin: 0, fontSize: 12 }}>
                正在测量纸面屏幕坐标…
              </p>
            )}
            <button
              type="button"
              className="pw-btn pw-btn-ghost pw-btn-xs"
              disabled={!otdDisplayRect}
              onClick={() => void handleCopyOtdCoords()}
            >
              <Copy size={12} />
              <span>{otdCopied ? "已复制坐标" : "复制 OTD 坐标"}</span>
            </button>
          </div>

          <div className="pw-ink-otd-section pw-ink-otd-offset">
            <div className="pw-ink-otd-label">
              <span>Y 偏移微调 (px)</span>
              <code>{safeOffsetY} px</code>
            </div>
            <input
              type="range"
              min={-60}
              max={60}
              step={2}
              value={Math.min(60, Math.max(-60, safeOffsetY))}
              aria-label="Y 偏移微调"
              onChange={(e) => onOffsetYChange(Number(e.target.value))}
            />
            <div className="pw-ink-otd-presets">
              <button
                type="button"
                className={`pw-ink-hud-btn is-compact ${safeOffsetY === 0 ? "is-active" : ""}`}
                onClick={() => onOffsetYChange(0)}
              >
                归零
              </button>
              {notchOffsetCandidate !== null ? (
                <button
                  type="button"
                  className={`pw-ink-hud-btn is-compact ${
                    safeOffsetY === notchOffsetCandidate ? "is-active" : ""
                  }`}
                  onClick={() => onOffsetYChange(notchOffsetCandidate)}
                >
                  刘海补偿 ({notchOffsetCandidate}px)
                </button>
              ) : null}
            </div>
          </div>

          <div className="pw-ink-otd-section">
            <div className="pw-ink-otd-label">
              <span>1:1 实体尺寸校准（px/mm）</span>
              <code>
                {layout.isAutoPxPerMm
                  ? `自动 ${layout.effectivePxPerMm.toFixed(2)} px/mm`
                  : `${layout.effectivePxPerMm.toFixed(2)} px/mm`}
              </code>
            </div>
            <input
              type="range"
              min={3.0}
              max={7.0}
              step={0.05}
              value={layout.effectivePxPerMm}
              aria-label="1:1 实体尺寸校准"
              onChange={(e) => onTabletPxPerMmChange?.(Number(e.target.value))}
            />
            <div className="pw-ink-otd-presets">
              {OTD_PRESETS.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  className={`pw-ink-hud-btn is-compact ${
                    p.value === 0
                      ? layout.isAutoPxPerMm
                        ? "is-active"
                        : ""
                      : !layout.isAutoPxPerMm && Math.abs(layout.effectivePxPerMm - p.value) < 0.03
                        ? "is-active"
                        : ""
                  }`}
                  onClick={() => onTabletPxPerMmChange?.(p.value)}
                >
                  {p.value === 0 ? p.label : `${p.label} (${p.value})`}
                </button>
              ))}
            </div>
            <span className="pw-muted" style={{ fontSize: 11.5 }}>
              {`目标 1:1 尺寸：${layout.targetW} × ${layout.targetH} px（对应板面 ${Math.round(layout.tabletWidthMm)}×${Math.round(layout.tabletHeightMm)} mm${layout.activeDisplayPhysical ? `，已按屏幕 ${layout.activeDisplayPhysical.mmWidth}×${layout.activeDisplayPhysical.mmHeight} mm 自动计算` : ""}）`}
            </span>
          </div>

          <div className="pw-ink-otd-footer">
            <button
              type="button"
              className="pw-btn pw-btn-primary pw-btn-xs"
              onClick={() => void handleToggleBrowserFullscreen()}
            >
              {isBrowserFullscreen ? <Minimize2 size={12} /> : <Maximize2 size={12} />}
              <span>{isBrowserFullscreen ? "退出浏览器全屏" : "浏览器全屏独占"}</span>
            </button>
          </div>
        </div>
      </details>
    </div>
  );
}
