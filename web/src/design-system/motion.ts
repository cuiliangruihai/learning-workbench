import { useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";

/**
 * Exact damped harmonic oscillator spring curves (sampled to <= 0.4% settling residual)
 * matching CSS `--wb-spring-*` tokens for Web Animations API calls.
 * Weight hierarchy: settle (Heavy 0%) -> gentle (0.5%) -> fluid (Medium 2.8%)
 *                   -> snappy (Light 5.8%) -> bouncy (Celebratory 11.6%).
 */
export const SPRING_CURVES = {
  settle:
    "linear(0, 0.0643, 0.1984, 0.3482, 0.4879, 0.6074, 0.7044, 0.7806, 0.839, 0.8829, 0.9155, 0.9394, 0.9568, 0.9693, 0.9783, 0.9847, 0.9893, 0.9925, 0.9948, 0.9964, 1)",
  gentle:
    "linear(0, 0.0693, 0.2182, 0.3873, 0.5452, 0.6782, 0.7826, 0.8602, 0.9152, 0.9524, 0.9764, 0.9909, 0.9991, 1.0032, 1.0048, 1.005, 1.0044, 1.0036, 1.0028, 1.002, 1)",
  fluid:
    "linear(0, 0.0774, 0.2461, 0.4384, 0.6161, 0.7615, 0.8699, 0.9441, 0.9902, 1.0154, 1.0263, 1.0283, 1.0253, 1.0203, 1.0148, 1.01, 1.006, 1.0032, 1.0013, 1.0001, 1)",
  snappy:
    "linear(0, 0.0923, 0.2921, 0.5152, 0.7133, 0.8652, 0.9675, 1.0267, 1.0534, 1.0585, 1.0514, 1.0391, 1.0262, 1.015, 1.0066, 1.0011, 0.998, 0.9967, 0.9966, 0.9971, 1)",
  bouncy:
    "linear(0, 0.1059, 0.3386, 0.5981, 0.8225, 0.9837, 1.078, 1.1162, 1.1154, 1.0926, 1.0618, 1.0325, 1.0096, 0.9948, 0.9874, 0.9857, 0.9875, 0.9909, 0.9946, 0.9977, 0.9999, 1.0012, 1)",
} as const;

/**
 * Directional easing curves matching CSS `--wb-ease-*` tokens.
 * Enter -> decelerate (ease-out); Exit -> accelerate (ease-in); Reposition/Shake -> symmetric.
 */
export const EASING_CURVES = {
  enter: "cubic-bezier(0.16, 1, 0.3, 1)",
  exit: "cubic-bezier(0.32, 0, 0.67, 0)",
  exitFast: "cubic-bezier(0.7, 0, 0.84, 0)",
  move: "cubic-bezier(0.65, 0, 0.35, 1)",
} as const;

/** Canonical durations (ms) matching CSS `--wb-dur-*` tokens (Enter > Exit). */
export const MOTION_DURATIONS = {
  press: 65,
  hover: 90,
  fast: 120,
  close: 170,
  snap: 220,
  move: 260,
  open: 300,
  reveal: 320,
  shake: 360,
} as const;

export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export interface SlidingIndicatorResult {
  visible: boolean;
  animated: boolean;
  style: CSSProperties;
}

export interface SlidingIndicatorOptions {
  /** CSS selector to locate the active item inside containerRef. */
  selector?: string;
  /** Optional axis lock when only one dimension should track the active element. */
  axis?: "both" | "x" | "y";
}

const DEFAULT_ACTIVE_SELECTOR =
  '[data-motion-active="true"], [aria-selected="true"], [aria-current="page"], [aria-pressed="true"], .is-active';

/**
 * Measures the active element inside a navigation rail, tablist, or segmented control
 * and returns a GPU-composited `translate3d` + `width`/`height` style for a floating glider.
 * Positions silently on initial mount and glides with spring physics on subsequent changes.
 */
export function useSlidingIndicator(
  containerRef: RefObject<HTMLElement | null>,
  activeKey: string | number | null | undefined,
  options: SlidingIndicatorOptions = {},
): SlidingIndicatorResult {
  const { selector = DEFAULT_ACTIVE_SELECTOR, axis = "both" } = options;
  const [rect, setRect] = useState<{
    x: number;
    y: number;
    width: number;
    height: number;
  } | null>(null);
  const [animated, setAnimated] = useState(false);
  const hasMountedRectRef = useRef(false);
  const selectorRef = useRef(selector);
  selectorRef.current = selector;
  const containerSizeRef = useRef<{ w: number; h: number } | null>(null);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) {
      hasMountedRectRef.current = false;
      setRect(null);
      return;
    }

    const target = container.querySelector<HTMLElement>(selector);
    if (!target) {
      hasMountedRectRef.current = false;
      setRect(null);
      return;
    }
    const cBox = container.getBoundingClientRect();
    const tBox = target.getBoundingClientRect();
    if (tBox.width <= 0 && tBox.height <= 0) {
      hasMountedRectRef.current = false;
      setRect(null);
      return;
    }

    containerSizeRef.current = { w: Math.round(cBox.width), h: Math.round(cBox.height) };
    const next = {
      x:
        Math.round((tBox.left - cBox.left - container.clientLeft + container.scrollLeft) * 10) / 10,
      y: Math.round((tBox.top - cBox.top - container.clientTop + container.scrollTop) * 10) / 10,
      width: Math.round(tBox.width * 10) / 10,
      height: Math.round(tBox.height * 10) / 10,
    };

    const shouldAnimate = hasMountedRectRef.current && !prefersReducedMotion();
    hasMountedRectRef.current = true;
    setAnimated(shouldAnimate);
    setRect((prev) =>
      prev &&
      prev.x === next.x &&
      prev.y === next.y &&
      prev.width === next.width &&
      prev.height === next.height
        ? prev
        : next,
    );
  }, [containerRef, activeKey, selector]);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === "undefined") return;

    const ro = new ResizeObserver(() => {
      const cBox = container.getBoundingClientRect();
      const curSize = { w: Math.round(cBox.width), h: Math.round(cBox.height) };
      const prevSize = containerSizeRef.current;
      if (prevSize && prevSize.w === curSize.w && prevSize.h === curSize.h) {
        return;
      }
      containerSizeRef.current = curSize;
      const target = container.querySelector<HTMLElement>(selectorRef.current);
      if (!target) return;
      const tBox = target.getBoundingClientRect();
      if (tBox.width <= 0 && tBox.height <= 0) return;
      const next = {
        x:
          Math.round((tBox.left - cBox.left - container.clientLeft + container.scrollLeft) * 10) /
          10,
        y: Math.round((tBox.top - cBox.top - container.clientTop + container.scrollTop) * 10) / 10,
        width: Math.round(tBox.width * 10) / 10,
        height: Math.round(tBox.height * 10) / 10,
      };
      setAnimated(false);
      setRect((prev) =>
        prev &&
        prev.x === next.x &&
        prev.y === next.y &&
        prev.width === next.width &&
        prev.height === next.height
          ? prev
          : next,
      );
    });
    ro.observe(container);
    return () => ro.disconnect();
  }, [containerRef]);

  if (!rect) {
    return {
      visible: false,
      animated: false,
      style: { opacity: 0 },
    };
  }

  const style: CSSProperties = {
    opacity: 1,
    transform:
      axis === "x"
        ? `translate3d(${rect.x}px, 0, 0)`
        : axis === "y"
          ? `translate3d(0, ${rect.y}px, 0)`
          : `translate3d(${rect.x}px, ${rect.y}px, 0)`,
    ...(axis !== "y" ? { width: `${rect.width}px` } : {}),
    ...(axis !== "x" ? { height: `${rect.height}px` } : {}),
  };

  return { visible: true, animated, style };
}

export interface FlipGroupOptions {
  duration?: number;
  easing?: string;
  enterAnimation?: boolean;
  enterDuration?: number;
  enterEasing?: string;
  scale?: number;
}

/**
 * True GPU FLIP layout choreography for lists and spatial canvases.
 * Tracks `[data-flip-id]` elements across updates: moved elements glide smoothly with
 * spring physics via Web Animations API, and newly inserted elements optionally spring-land.
 */
export function useFlipGroup(
  containerRef: RefObject<HTMLElement | null>,
  depKey: string,
  options: FlipGroupOptions = {},
): void {
  const {
    duration = MOTION_DURATIONS.move,
    easing = SPRING_CURVES.fluid,
    enterAnimation = true,
    enterDuration = MOTION_DURATIONS.move,
    enterEasing = SPRING_CURVES.snappy,
    scale = 1,
  } = options;
  const prevRectsRef = useRef<Map<string, { left: number; top: number }>>(new Map());
  const activeAnimsRef = useRef<WeakMap<HTMLElement, Animation>>(new WeakMap());
  const initializedRef = useRef(false);
  const scaleRef = useRef(scale);
  scaleRef.current = scale;

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const nodes = container.querySelectorAll<HTMLElement>("[data-flip-id]");
    const nextRects = new Map<string, { left: number; top: number }>();
    const prevRects = prevRectsRef.current;
    const activeAnims = activeAnimsRef.current;
    const reduced = prefersReducedMotion();
    const invScale = scaleRef.current > 0 ? 1 / scaleRef.current : 1;

    nodes.forEach((el) => {
      const id = el.dataset.flipId;
      if (!id) return;

      const runningAnim = activeAnims.get(el);
      let fromRect = prevRects.get(id);
      if (runningAnim && runningAnim.playState === "running") {
        const midBox = el.getBoundingClientRect();
        fromRect = { left: midBox.left, top: midBox.top };
        runningAnim.cancel();
        activeAnims.delete(el);
      }

      const box = el.getBoundingClientRect();
      nextRects.set(id, { left: box.left, top: box.top });

      if (!initializedRef.current || reduced || typeof el.animate !== "function") return;
      if (el.dataset.flipSkip === "true") return;

      if (fromRect) {
        const dx = (fromRect.left - box.left) * invScale;
        const dy = (fromRect.top - box.top) * invScale;
        if (Math.hypot(dx, dy) > 0.75) {
          const anim = el.animate(
            [
              { transform: `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0)` },
              { transform: "translate3d(0, 0, 0)" },
            ],
            { duration, easing, composite: "add" },
          );
          if (anim && typeof anim.cancel === "function") {
            activeAnims.set(el, anim);
            anim.onfinish = () => {
              if (activeAnims.get(el) === anim) activeAnims.delete(el);
            };
          }
        }
      } else if (enterAnimation) {
        const anim = el.animate(
          [
            { opacity: 0, transform: "translate3d(0, 8px, 0) scale(0.95)" },
            { opacity: 1, transform: "translate3d(0, 0, 0) scale(1)" },
          ],
          { duration: enterDuration, easing: enterEasing },
        );
        if (anim && typeof anim.cancel === "function") {
          activeAnims.set(el, anim);
          anim.onfinish = () => {
            if (activeAnims.get(el) === anim) activeAnims.delete(el);
          };
        }
      }
    });

    prevRectsRef.current = nextRects;
    initializedRef.current = true;
  }, [containerRef, depKey, duration, easing, enterAnimation, enterDuration, enterEasing]);
}

export interface DragTiltState {
  tiltDeg: number;
  scale: number;
  x: number;
  y: number;
}

export interface DragTiltController {
  start: (x: number, y: number) => void;
  move: (x: number, y: number) => void;
  stop: () => void;
  step: (dtSec: number) => DragTiltState;
  getState: () => DragTiltState;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

/**
 * Frame-rate-independent pointer velocity + underdamped tilt & pickup-scale spring
 * for tactile card dragging (Apple Freeform / Craft card physics).
 */
export function createDragTiltController(
  getElement: () => HTMLElement | null,
  opts: {
    maxTiltDeg?: number;
    velocityGain?: number;
    pickupScale?: number;
    tiltStiffness?: number;
    tiltDamping?: number;
  } = {},
): DragTiltController {
  const maxTilt = opts.maxTiltDeg ?? 9;
  const velocityGain = opts.velocityGain ?? 0.011;
  const pickupScale = opts.pickupScale ?? 1.045;
  const tiltStiffness = opts.tiltStiffness ?? 260;
  const tiltDamping = opts.tiltDamping ?? 18;

  let rafId = 0;
  let running = false;
  let lastTime = 0;
  let lastPointerTime = 0;

  let curX = 0;
  let curY = 0;
  let lastX = 0;
  let smoothedVx = 0;

  let tilt = 0;
  let tiltVel = 0;
  let scale = 0.94;
  let scaleVel = 0;

  const applyTransform = () => {
    const el = getElement();
    if (!el) return;
    if (prefersReducedMotion()) {
      el.style.transform = `translate3d(${curX}px, ${curY}px, 0) translate(-50%, -50%) scale(1.02)`;
      return;
    }
    el.style.transform = `translate3d(${curX.toFixed(1)}px, ${curY.toFixed(1)}px, 0) translate(-50%, -50%) rotate(${tilt.toFixed(2)}deg) scale(${scale.toFixed(4)})`;
  };

  const step = (rawDt: number): DragTiltState => {
    const dt = clamp(rawDt, 0.001, 1 / 30);
    // Exponential velocity decay when pointer pauses (frame-rate independent)
    const decay = Math.exp(-14 * dt);
    smoothedVx *= decay;

    const targetTilt = clamp(smoothedVx * velocityGain, -maxTilt, maxTilt);
    const tiltAcc = (targetTilt - tilt) * tiltStiffness - tiltVel * tiltDamping;
    tiltVel += tiltAcc * dt;
    tilt += tiltVel * dt;

    const scaleAcc = (pickupScale - scale) * 340 - scaleVel * 20;
    scaleVel += scaleAcc * dt;
    scale += scaleVel * dt;

    applyTransform();
    return { tiltDeg: tilt, scale, x: curX, y: curY };
  };

  const isSettled = () =>
    Math.abs(smoothedVx) < 0.5 &&
    Math.abs(tilt) < 0.04 &&
    Math.abs(tiltVel) < 0.04 &&
    Math.abs(pickupScale - scale) < 0.0005 &&
    Math.abs(scaleVel) < 0.005;

  const loop = (now: number) => {
    if (!running) {
      rafId = 0;
      return;
    }
    const dt = lastTime > 0 ? (now - lastTime) / 1000 : 1 / 60;
    lastTime = now;
    step(dt);
    if (isSettled()) {
      smoothedVx = 0;
      tilt = 0;
      tiltVel = 0;
      scale = pickupScale;
      scaleVel = 0;
      applyTransform();
      rafId = 0;
      return;
    }
    rafId = window.requestAnimationFrame(loop);
  };

  const ensureLoop = () => {
    if (!running || rafId || typeof window === "undefined" || prefersReducedMotion()) return;
    lastTime = performance.now();
    rafId = window.requestAnimationFrame(loop);
  };

  return {
    start(x: number, y: number) {
      curX = x;
      curY = y;
      lastX = x;
      smoothedVx = 0;
      tilt = 0;
      tiltVel = 0;
      scale = 0.94;
      scaleVel = 0;
      lastTime = performance.now();
      lastPointerTime = lastTime;
      running = true;
      applyTransform();
      if (rafId && typeof window !== "undefined") {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      ensureLoop();
    },
    move(x: number, y: number) {
      const now = performance.now();
      const dt = Math.max(0.004, Math.min(0.1, (now - lastPointerTime) / 1000));
      const instantVx = (x - lastX) / dt;
      const alpha = 1 - Math.exp(-18 * dt);
      smoothedVx += (instantVx - smoothedVx) * alpha;
      lastX = x;
      curX = x;
      curY = y;
      lastPointerTime = now;
      applyTransform();
      ensureLoop();
    },
    stop() {
      running = false;
      if (rafId && typeof window !== "undefined") {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    },
    step,
    getState() {
      return { tiltDeg: tilt, scale, x: curX, y: curY };
    },
  };
}
