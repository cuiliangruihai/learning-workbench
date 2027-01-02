import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { isTauriRuntime } from "@/contracts/ipc";
import { tabletApi } from "./api";
import type { OtdRect, OtdStatus, TabletDriverPort, ViewportOriginSample } from "./types";
import {
  measureElementScreenRect,
  rectsWithinTolerance,
  sampleViewportOrigin,
  type WindowGeometrySnapshot,
} from "./viewportGeometry";

const SYNC_DEBOUNCE_MS = 120;
const BLUR_RESTORE_DELAY_MS = 180;
const WINDOW_MOVE_POLL_MS = 400;
const HEARTBEAT_INTERVAL_MS = 15_000;
const RECONNECT_THROTTLE_MS = 1_500;
const RECONNECT_POLL_MS = 4_000;
const RECONNECT_MAX_MS = 30_000;

function inForeground() {
  return document.visibilityState === "visible" && document.hasFocus();
}

function createTabletClientId(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

async function readTauriWindowGeometry(): Promise<WindowGeometrySnapshot | null> {
  if (!isTauriRuntime()) return null;
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    const win = getCurrentWindow();
    const [pos, scale] = await Promise.all([win.innerPosition(), win.scaleFactor()]);
    const factor = Number.isFinite(scale) && scale > 0 ? scale : 1;
    return {
      screenX: pos.x / factor,
      screenY: pos.y / factor,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      outerWidth: window.innerWidth,
      outerHeight: window.innerHeight,
    };
  } catch {
    return null;
  }
}

export interface UseTabletAreaLockOptions {
  /** Element whose on-screen bounding box defines the locked tablet Display Area. */
  targetRef: RefObject<HTMLElement | null>;
  /** Actively maintain the area lock whenever the tablet driver is available. */
  enabled: boolean;
  /** Keep background reconnect polling active even while the tablet is temporarily disconnected. */
  autoLockDesired?: boolean;
  /** Sample trusted pointer events to measure viewport origin (e.g. while settings popover is open). */
  observeViewportOrigin?: boolean;
  rotation?: 0 | 90 | 270;
  lockAspectRatio?: boolean;
  offsetY?: number;
  /** Re-sync on scroll events (needed when the writing surface lives inside a scrollable page). */
  trackScroll?: boolean;
  /** Opaque value whose change triggers a clean coordinate re-sync without unlocking. */
  syncKey?: string | number;
  syncKeyDelayMs?: number;
  clientIdPrefix?: string;
  defaultErrorMessage?: string;
  driver?: TabletDriverPort;
  onLockError?: (message: string) => void;
  onViewportOriginSampled?: () => void;
}

export interface TabletAreaLockController {
  status: OtdStatus | null;
  available: boolean;
  locked: boolean;
  /** Most recent failure from a lock / restore / restart request (cleared on success). */
  lockError: string | null;
  /** Combined display error: active lock error if present, otherwise driver status error. */
  syncError: string | null;
  restarting: boolean;
  measureRect: () => OtdRect | null;
  refresh: (force?: boolean) => Promise<void>;
  restoreFull: () => Promise<void>;
  restartDaemon: () => Promise<void>;
  triggerSync: (delayMs?: number) => void;
  invalidateSentArea: () => void;
}

/**
 * Deep module encapsulating tablet Display Area synchronization:
 * - initial status probe & post-mount reconnect detection
 * - trusted pointer viewport-origin calibration
 * - debounced lock with 1px / rotation / aspect-ratio deduplication
 * - ResizeObserver, resize, fullscreen, scroll, window-move polling, focus/blur, visibility & pagehide recovery
 * - 15s lease heartbeat & stale async lock rollback
 */
export function useTabletAreaLock({
  targetRef,
  enabled,
  autoLockDesired = enabled,
  observeViewportOrigin = enabled,
  rotation = 0,
  lockAspectRatio = true,
  offsetY = 0,
  trackScroll = false,
  syncKey,
  syncKeyDelayMs = SYNC_DEBOUNCE_MS,
  clientIdPrefix = "tablet",
  defaultErrorMessage = "无法锁定数位板区域，检查连接后重试。",
  driver = tabletApi,
  onLockError,
  onViewportOriginSampled,
}: UseTabletAreaLockOptions): TabletAreaLockController {
  const [status, setStatus] = useState<OtdStatus | null>(null);
  const [lockError, setLockError] = useState<string | null>(null);
  const [restarting, setRestarting] = useState(false);

  const clientIdRef = useRef<string>(createTabletClientId(clientIdPrefix));
  const viewportOriginRef = useRef<ViewportOriginSample | null>(null);
  const nativeWinRef = useRef<WindowGeometrySnapshot | null>(null);
  const lastSentRectRef = useRef<OtdRect | null>(null);
  const lastSentRotationRef = useRef<0 | 90 | 270 | null>(null);
  const lastSentAspectLockRef = useRef<boolean | null>(null);
  const isCurrentlyLockedRef = useRef(false);
  const mountedRef = useRef(true);
  const scheduleSyncRef = useRef<((delayMs?: number) => void) | null>(null);

  const rotationRef = useRef<0 | 90 | 270>(rotation);
  rotationRef.current = rotation;
  const lockAspectRatioRef = useRef<boolean>(lockAspectRatio);
  lockAspectRatioRef.current = lockAspectRatio;
  const enabledRef = useRef<boolean>(enabled);
  enabledRef.current = enabled;
  const driverRef = useRef<TabletDriverPort>(driver);
  driverRef.current = driver;
  const defaultErrorMessageRef = useRef<string>(defaultErrorMessage);
  defaultErrorMessageRef.current = defaultErrorMessage;
  const onLockErrorRef = useRef(onLockError);
  onLockErrorRef.current = onLockError;
  const onViewportOriginSampledRef = useRef(onViewportOriginSampled);
  onViewportOriginSampledRef.current = onViewportOriginSampled;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const measureRect = useCallback((): OtdRect | null => {
    const nativeWin = nativeWinRef.current;
    if (nativeWin) {
      return measureElementScreenRect(targetRef.current, null, offsetY, nativeWin, true);
    }
    return measureElementScreenRect(targetRef.current, viewportOriginRef.current, offsetY);
  }, [targetRef, offsetY]);
  const measureRectRef = useRef(measureRect);
  measureRectRef.current = measureRect;

  const invalidateSentArea = useCallback(() => {
    lastSentRectRef.current = null;
    lastSentRotationRef.current = null;
    lastSentAspectLockRef.current = null;
  }, []);

  const triggerSync = useCallback((delayMs = SYNC_DEBOUNCE_MS) => {
    scheduleSyncRef.current?.(delayMs);
  }, []);

  const refresh = useCallback(async (force = false) => {
    try {
      const next = await driverRef.current.getStatus(force);
      if (!mountedRef.current) return;
      setStatus(next);
      setLockError(null);
      isCurrentlyLockedRef.current = Boolean(next.locked);
    } catch {
      // Ignore when running outside a local tablet-capable server.
    }
  }, []);

  useEffect(() => {
    void refresh(false);
  }, [refresh]);

  const available = Boolean(status?.available);
  const locked = Boolean(enabled && available && status?.locked);

  // Auto-detect when a tablet connects or the driver starts after mount.
  useEffect(() => {
    if (!status?.enabled || available) return;
    let lastCheckAt = -Infinity;
    let delay = RECONNECT_POLL_MS;
    let timer: number | undefined;
    let checking = false;
    let cancelled = false;
    const pause = () => window.clearTimeout(timer);
    function schedule() {
      pause();
      if (autoLockDesired && !cancelled && inForeground()) {
        timer = window.setTimeout(() => void check(true), delay);
      }
    }
    // A disconnected probe can launch several native commands. Wait for it
    // to finish before starting the countdown for the next one.
    async function check(periodic = false) {
      if (checking || !inForeground()) return;
      pause();
      const now = Date.now();
      if (now - lastCheckAt >= RECONNECT_THROTTLE_MS) {
        lastCheckAt = now;
        checking = true;
        delay = periodic ? Math.min(delay * 2, RECONNECT_MAX_MS) : RECONNECT_POLL_MS;
        await refresh();
        checking = false;
      }
      schedule();
    }
    const resume = () => void check();
    const onVisibility = () => (document.hidden ? pause() : resume());
    const onPenActivity = (e: PointerEvent) => {
      if (e.pointerType === "pen") resume();
    };
    schedule();
    window.addEventListener("focus", resume);
    window.addEventListener("blur", pause);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pointerdown", onPenActivity, { passive: true, capture: true });
    return () => {
      cancelled = true;
      pause();
      window.removeEventListener("focus", resume);
      window.removeEventListener("blur", pause);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pointerdown", onPenActivity, { capture: true });
    };
  }, [status?.enabled, available, autoLockDesired, refresh]);

  // Sample exact browser viewport screen origin from trusted pointer events.
  // Inside Tauri desktop WKWebView, native `innerPosition()` is used instead because WebKit
  // reports inverted `window.screenY` and zero outer dimensions.
  useEffect(() => {
    if (!observeViewportOrigin || isTauriRuntime()) return;
    const onPointerSample = (e: PointerEvent) => {
      const sample = sampleViewportOrigin(e);
      if (!sample) return;
      const prev = viewportOriginRef.current;
      const originChanged =
        !prev ||
        Math.abs(sample.x - (prev.x + (sample.screenX - prev.screenX))) >= 2 ||
        Math.abs(sample.y - (prev.y + (sample.screenY - prev.screenY))) >= 2;
      viewportOriginRef.current = sample;
      if (!originChanged) return;
      onViewportOriginSampledRef.current?.();
      if (enabledRef.current && available) {
        const measured = measureRectRef.current();
        if (measured && !rectsWithinTolerance(measured, lastSentRectRef.current, 1)) {
          scheduleSyncRef.current?.(SYNC_DEBOUNCE_MS);
        }
      }
    };
    window.addEventListener("pointermove", onPointerSample, { passive: true, capture: true });
    window.addEventListener("pointerdown", onPointerSample, { passive: true, capture: true });
    return () => {
      window.removeEventListener("pointermove", onPointerSample, { capture: true });
      window.removeEventListener("pointerdown", onPointerSample, { capture: true });
    };
  }, [observeViewportOrigin, available]);

  // Maintain active Display Area lock while focused & visible; restore cleanly on blur/hide/unmount.
  useEffect(() => {
    if (!enabled || !available) {
      scheduleSyncRef.current = null;
      return;
    }

    const clientId = clientIdRef.current;
    let cancelled = false;
    let syncTimer: number | null = null;
    let blurTimer: number | null = null;
    let lastWindowPos = { x: window.screenX, y: window.screenY };

    const clearSyncTimer = () => {
      if (syncTimer !== null) {
        window.clearTimeout(syncTimer);
        syncTimer = null;
      }
    };

    const clearBlurTimer = () => {
      if (blurTimer !== null) {
        window.clearTimeout(blurTimer);
        blurTimer = null;
      }
    };

    const restoreNow = (keepalive = false) => {
      clearSyncTimer();
      lastSentRectRef.current = null;
      isCurrentlyLockedRef.current = false;
      void driverRef.current
        .restore({ clientId }, keepalive)
        .then((next) => {
          if (!mountedRef.current || cancelled) return;
          setStatus(next);
          setLockError(null);
        })
        .catch(() => {});
    };

    const runSyncNow = () => {
      if (cancelled || !inForeground()) return;
      if (isTauriRuntime() && !nativeWinRef.current) {
        void readTauriWindowGeometry().then((geom) => {
          if (cancelled || !geom) return;
          nativeWinRef.current = geom;
          lastWindowPos = { x: geom.screenX, y: geom.screenY };
          runSyncNow();
        });
        return;
      }
      const measured = measureRectRef.current();
      if (!measured) return;
      const rot = rotationRef.current;
      const aspectLock = lockAspectRatioRef.current;
      if (
        isCurrentlyLockedRef.current &&
        lastSentRotationRef.current === rot &&
        lastSentAspectLockRef.current === aspectLock &&
        rectsWithinTolerance(measured, lastSentRectRef.current, 1)
      ) {
        return;
      }
      lastSentRectRef.current = measured;
      lastSentRotationRef.current = rot;
      lastSentAspectLockRef.current = aspectLock;
      void driverRef.current
        .lockArea({
          left: measured.left,
          top: measured.top,
          width: measured.width,
          height: measured.height,
          clientId,
          tabletRotation: rot,
          lockAspectRatio: aspectLock,
        })
        .then((next) => {
          if (cancelled) {
            if (next.locked) {
              void driverRef.current.restore({ clientId }).catch(() => {});
            }
            return;
          }
          if (!mountedRef.current) return;
          setStatus(next);
          setLockError(null);
          isCurrentlyLockedRef.current = Boolean(next.locked);
        })
        .catch((err: unknown) => {
          if (!mountedRef.current || cancelled) return;
          lastSentRectRef.current = null;
          isCurrentlyLockedRef.current = false;
          const message = err instanceof Error ? err.message : defaultErrorMessageRef.current;
          setStatus((prev) => prev && { ...prev, locked: false, lockedArea: null });
          setLockError(message);
          onLockErrorRef.current?.(message);
        });
    };

    const scheduleSync = (delayMs = SYNC_DEBOUNCE_MS) => {
      clearSyncTimer();
      syncTimer = window.setTimeout(() => {
        syncTimer = null;
        runSyncNow();
      }, delayMs);
    };

    scheduleSyncRef.current = scheduleSync;
    scheduleSync(SYNC_DEBOUNCE_MS);

    const targetEl = targetRef.current;
    const ro =
      targetEl && typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => scheduleSync(SYNC_DEBOUNCE_MS))
        : null;
    if (ro && targetEl) ro.observe(targetEl);

    const onResize = () => {
      viewportOriginRef.current = null;
      if (isTauriRuntime()) {
        void readTauriWindowGeometry().then((geom) => {
          if (cancelled || !geom) return;
          nativeWinRef.current = geom;
          lastWindowPos = { x: geom.screenX, y: geom.screenY };
          scheduleSync(SYNC_DEBOUNCE_MS);
        });
        return;
      }
      scheduleSync(SYNC_DEBOUNCE_MS);
    };

    const onFullscreenChange = () => {
      viewportOriginRef.current = null;
      lastSentRectRef.current = null;
      scheduleSync(SYNC_DEBOUNCE_MS);
    };

    const onScroll = () => {
      scheduleSync(80);
    };

    const onFocus = () => {
      clearBlurTimer();
      startPolling();
      nativeWinRef.current = null;
      lastSentRectRef.current = null;
      scheduleSync(SYNC_DEBOUNCE_MS);
    };

    const onBlur = () => {
      stopPolling();
      clearSyncTimer();
      clearBlurTimer();
      blurTimer = window.setTimeout(() => {
        blurTimer = null;
        restoreNow(false);
      }, BLUR_RESTORE_DELAY_MS);
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        stopPolling();
        clearBlurTimer();
        restoreNow(false);
      } else if (document.hasFocus()) {
        onFocus();
      }
    };

    const onPageHide = () => {
      stopPolling();
      clearBlurTimer();
      restoreNow(true);
    };

    const checkWindowPosition = () => {
      if (isTauriRuntime()) {
        void readTauriWindowGeometry().then((geom) => {
          if (cancelled || !geom) return;
          const prev = nativeWinRef.current;
          nativeWinRef.current = geom;
          if (
            !prev ||
            Math.abs(geom.screenX - prev.screenX) > 0 ||
            Math.abs(geom.screenY - prev.screenY) > 0
          ) {
            lastWindowPos = { x: geom.screenX, y: geom.screenY };
            lastSentRectRef.current = null;
            scheduleSync(SYNC_DEBOUNCE_MS);
          }
        });
        return;
      }
      if (window.screenX !== lastWindowPos.x || window.screenY !== lastWindowPos.y) {
        lastWindowPos = { x: window.screenX, y: window.screenY };
        lastSentRectRef.current = null;
        scheduleSync(SYNC_DEBOUNCE_MS);
      }
    };

    const heartbeat = () => {
      if (!isCurrentlyLockedRef.current || !inForeground()) return;
      void driverRef.current
        .heartbeat(clientId)
        .then((next) => {
          if (!mountedRef.current || cancelled) return;
          setStatus(next);
          isCurrentlyLockedRef.current = Boolean(next.locked);
        })
        .catch(() => {});
    };

    let movePoll: number | undefined;
    let heartbeatTimer: number | undefined;
    function startPolling() {
      if (movePoll !== undefined || !inForeground()) return;
      lastWindowPos = { x: window.screenX, y: window.screenY };
      movePoll = window.setInterval(checkWindowPosition, WINDOW_MOVE_POLL_MS);
      heartbeatTimer = window.setInterval(heartbeat, HEARTBEAT_INTERVAL_MS);
    }
    function stopPolling() {
      window.clearInterval(movePoll);
      window.clearInterval(heartbeatTimer);
      movePoll = heartbeatTimer = undefined;
    }

    startPolling();
    window.addEventListener("resize", onResize);
    if (trackScroll) window.addEventListener("scroll", onScroll, true);
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    window.addEventListener("pagehide", onPageHide);
    document.addEventListener("fullscreenchange", onFullscreenChange);
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      cancelled = true;
      scheduleSyncRef.current = null;
      clearSyncTimer();
      clearBlurTimer();
      stopPolling();
      ro?.disconnect();
      window.removeEventListener("resize", onResize);
      if (trackScroll) window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("pagehide", onPageHide);
      document.removeEventListener("fullscreenchange", onFullscreenChange);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      if (isCurrentlyLockedRef.current) {
        lastSentRectRef.current = null;
        isCurrentlyLockedRef.current = false;
        void driverRef.current.restore({ clientId }).catch(() => {});
      }
    };
  }, [enabled, available, targetRef, trackScroll]);

  // Re-sync coordinates cleanly without unlock flicker when geometry or layout inputs change.
  useEffect(() => {
    if (!enabled || !available) return;
    scheduleSyncRef.current?.(syncKeyDelayMs);
  }, [enabled, available, rotation, lockAspectRatio, offsetY, syncKey, syncKeyDelayMs]);

  const restoreFull = useCallback(async () => {
    lastSentRectRef.current = null;
    isCurrentlyLockedRef.current = false;
    try {
      const next = await driverRef.current.restore({ force: true });
      if (!mountedRef.current) return;
      setStatus(next);
      setLockError(null);
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      const message =
        err instanceof Error && /[\u4e00-\u9fff]/.test(err.message)
          ? err.message
          : "无法恢复数位板全屏映射，检查连接后重试。";
      setLockError(message);
    }
  }, []);

  const restartDaemon = useCallback(async () => {
    if (restarting) return;
    setRestarting(true);
    setLockError(null);
    invalidateSentArea();
    isCurrentlyLockedRef.current = false;
    try {
      const next = await driverRef.current.restart();
      if (!mountedRef.current) return;
      setStatus(next);
      if (next.available && enabledRef.current) {
        scheduleSyncRef.current?.(150);
      }
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      const message =
        err instanceof Error && /[\u4e00-\u9fff]/.test(err.message)
          ? err.message
          : "无法重启数位板驱动，检查驱动运行状态后重试。";
      setLockError(message);
    } finally {
      if (mountedRef.current) setRestarting(false);
    }
  }, [invalidateSentArea, restarting]);

  return {
    status,
    available,
    locked,
    lockError,
    syncError: lockError ?? status?.error ?? null,
    restarting,
    measureRect,
    refresh,
    restoreFull,
    restartDaemon,
    triggerSync,
    invalidateSentArea,
  };
}
