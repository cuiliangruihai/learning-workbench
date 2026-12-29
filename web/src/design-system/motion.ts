import { useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";

/**
 * Exact damped harmonic oscillator spring curves (sampled to <= 0.4% settling residual)
 * matching CSS `--wb-spring-*` tokens for Web Animations API calls.
 */
export const SPRING_CURVES = {
  snappy:
    "linear(0, 0.0779, 0.2542, 0.4621, 0.6584, 0.8202, 0.939, 1.0161, 1.0581, 1.0741, 1.0727, 1.0615, 1.0463, 1.031, 1.0177, 1.0076, 1.0006, 0.9966, 0.9947, 0.9944, 1)",
  bouncy:
    "linear(0, 0.0909, 0.2983, 0.5415, 0.7655, 0.9405, 1.0564, 1.1171, 1.1342, 1.1221, 1.0943, 1.0616, 1.0315, 1.008, 0.9925, 0.9843, 0.982, 0.9836, 0.9873, 0.9917, 0.9958, 0.9989, 1)",
  fluid:
    "linear(0, 0.0598, 0.1973, 0.3644, 0.5302, 0.6772, 0.7972, 0.8885, 0.9532, 0.9957, 1.0206, 1.0326, 1.036, 1.034, 1.0291, 1.0231, 1.0171, 1.0118, 1.0075, 1.0041, 1)",
  gentle:
    "linear(0, 0.0602, 0.1984, 0.3663, 0.5329, 0.6802, 0.8003, 0.8914, 0.9559, 0.9978, 1.0222, 1.0338, 1.0368, 1.0344, 1.0293, 1.0231, 1.017, 1.0116, 1.0072, 1.0039, 1)",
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
    duration = 260,
    easing = SPRING_CURVES.fluid,
    enterAnimation = true,
    enterDuration = 300,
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
            { opacity: 0, transform: "translate3d(0, 8px, 0) scale(0.92)" },
            { opacity: 1, transform: "translate3d(0, 0, 0) scale(1)" },
          ],
          { duration: enterDuration, easing: SPRING_CURVES.bouncy },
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
  }, [containerRef, depKey, duration, easing, enterAnimation, enterDuration]);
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
