import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { serviceOrigin } from "@/contracts/serviceOrigin";
import { loadPanel } from "@/loadPanel";
import type { DataSourceMode } from "@/practice/types";
import type { GraphDiagram, InteractiveDiagram, ParametricDiagram } from "./ParametricCanvas";
import "./illustration.css";

const LazyParametricCanvas = loadPanel(() =>
  import("./ParametricCanvas").then((module) => module.ParametricCanvas),
);

type Point = { x: number; y: number };
type Mark = { color?: "ink" | "muted" | "blue" | "orange" | "green" } & (
  | (Point & { kind: "text"; text: string })
  | { kind: "line"; points: Point[]; dashed?: boolean; arrow?: boolean }
  | (Point & { kind: "ellipse"; rx: number; ry: number; fill?: boolean })
  | (Point & { kind: "rect"; width: number; height: number; fill?: boolean })
);
interface FrameDiagram {
  mode?: "frames";
  title: string;
  base?: Mark[];
  slider?: string;
  frames: { label: string; caption: string; marks: Mark[] }[];
}
type Diagram = FrameDiagram | ParametricDiagram | GraphDiagram;
interface Snapshot {
  revision: string | null;
  diagram: Diagram | null;
}

function Shape({ mark }: { mark: Mark }) {
  const color = "var(--figure-" + (mark.color ?? "ink") + ")";
  if (mark.kind === "text")
    return (
      <text x={mark.x} y={mark.y} fill={color} textAnchor="middle" dominantBaseline="central">
        {mark.text}
      </text>
    );
  if (mark.kind === "line") {
    const { points } = mark;
    if (!Array.isArray(points) || points.length < 2) return null;
    const tip = points[points.length - 1];
    const from = points[points.length - 2];
    const angle = (Math.atan2(tip.y - from.y, tip.x - from.x) * 180) / Math.PI;
    return (
      <g
        stroke={color}
        strokeWidth={mark.color === "muted" ? 1 : 2}
        strokeLinejoin="round"
        strokeLinecap="round"
      >
        <polyline
          points={points.map((p) => p.x + "," + p.y).join(" ")}
          fill="none"
          strokeDasharray={mark.dashed ? "4 4" : undefined}
        />
        {mark.arrow ? (
          <path
            d="M -7 -4 L 0 0 L -7 4"
            transform={"translate(" + tip.x + " " + tip.y + ") rotate(" + angle + ")"}
            fill="none"
          />
        ) : null}
      </g>
    );
  }
  const style = {
    stroke: color,
    strokeWidth: 1.6,
    fill: mark.fill ? color : "none",
    fillOpacity: 0.13,
  };
  return mark.kind === "rect" ? (
    <rect x={mark.x} y={mark.y} width={mark.width} height={mark.height} rx={6} {...style} />
  ) : (
    <ellipse cx={mark.x} cy={mark.y} rx={mark.rx} ry={mark.ry} {...style} />
  );
}

function Figure({ diagram }: { diagram: FrameDiagram }) {
  const [index, setIndex] = useState(0);
  const prevBtnRef = useRef<HTMLButtonElement | null>(null);
  const nextBtnRef = useRef<HTMLButtonElement | null>(null);
  const { title, frames, slider } = diagram;
  if (!Array.isArray(frames) || frames.length === 0) return null;
  const safeIndex = Math.max(
    0,
    Math.min(frames.length - 1, Number.isFinite(index) ? Math.trunc(index) : 0),
  );
  const frame = frames[safeIndex];
  const frameMarks = Array.isArray(frame.marks) ? frame.marks : [];
  return (
    <details open className="mw-figure" onKeyDown={(e) => e.stopPropagation()}>
      <summary>
        <strong>{title}</strong>
        <ChevronDown size={16} aria-hidden="true" />
      </summary>
      <figure>
        <svg viewBox="0 0 400 200" role="img" aria-label={title + " · " + frame.label}>
          {Array.isArray(diagram.base)
            ? diagram.base.map((mark, i) => <Shape key={i} mark={mark} />)
            : null}
          {frameMarks.map((mark, i) => (
            <Shape key={i} mark={mark} />
          ))}
        </svg>
        {slider ? (
          <div className="mw-figure-range">
            <label>
              <span>{slider}</span>
              <input
                type="range"
                min={0}
                max={frames.length - 1}
                step={1}
                value={safeIndex}
                aria-valuetext={frame.label}
                onChange={(e) => {
                  const next = e.target.valueAsNumber;
                  if (Number.isFinite(next)) {
                    setIndex(Math.max(0, Math.min(frames.length - 1, Math.trunc(next))));
                  }
                }}
              />
            </label>
            <output>{frame.label}</output>
            <button
              ref={prevBtnRef}
              type="button"
              aria-label="上一步"
              onClick={() => {
                const next = Math.max(0, safeIndex - 1);
                setIndex(next);
                if (next <= 0) {
                  window.requestAnimationFrame(() => nextBtnRef.current?.focus());
                }
              }}
              disabled={safeIndex <= 0}
            >
              <ChevronLeft size={16} aria-hidden="true" />
            </button>
            <button
              ref={nextBtnRef}
              type="button"
              aria-label="下一步"
              onClick={() => {
                const next = Math.min(frames.length - 1, safeIndex + 1);
                setIndex(next);
                if (next >= frames.length - 1) {
                  window.requestAnimationFrame(() => prevBtnRef.current?.focus());
                }
              }}
              disabled={safeIndex >= frames.length - 1}
            >
              <ChevronRight size={16} aria-hidden="true" />
            </button>
          </div>
        ) : (
          <div role="group" aria-label="切换图解步骤" className="mw-figure-steps">
            {frames.map((item, i) => (
              <button
                key={i}
                type="button"
                aria-pressed={i === safeIndex}
                onClick={() => setIndex(i)}
              >
                {item.label}
              </button>
            ))}
          </div>
        )}
        <figcaption aria-live="polite">{frame.caption}</figcaption>
      </figure>
    </details>
  );
}

function isInteractiveDiagram(diagram: Diagram): diagram is InteractiveDiagram {
  return diagram.mode === "parametric" || diagram.mode === "graph";
}

function isValidDiagram(raw: unknown): raw is Diagram {
  if (!raw || typeof raw !== "object") return false;
  const candidate = raw as Partial<Diagram> & {
    mode?: string;
    frames?: unknown;
    graph?: { nodes?: unknown };
  };
  if (typeof candidate.title !== "string" || !candidate.title.trim()) return false;
  if (candidate.mode === "parametric") return true;
  if (candidate.mode === "graph") {
    return Boolean(
      candidate.graph &&
      typeof candidate.graph === "object" &&
      Array.isArray(candidate.graph.nodes) &&
      candidate.graph.nodes.length > 0,
    );
  }
  return Array.isArray(candidate.frames) && candidate.frames.length > 0;
}

function parseSnapshot(raw: string): Snapshot | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    const record = parsed as Partial<Snapshot>;
    const diagram = record.diagram;
    if (diagram !== null && diagram !== undefined && !isValidDiagram(diagram)) {
      return null;
    }
    return {
      revision: typeof record.revision === "string" ? record.revision : null,
      diagram: diagram ?? null,
    };
  } catch {
    return null;
  }
}

function Stream({
  url,
  empty,
}: {
  url: string;
  empty?: (state: { withdrawn: boolean }) => ReactNode;
}) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [hadDiagram, setHadDiagram] = useState(false);
  useEffect(() => {
    if (typeof EventSource === "undefined") return;
    let events: EventSource | undefined;
    function sync() {
      events?.close();
      if (document.hidden) return;
      events = new EventSource(url);
      events.onmessage = (event) => {
        const next = parseSnapshot(event.data);
        if (!next) return;
        if (next.diagram) setHadDiagram(true);
        setSnapshot(next);
      };
    }
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => {
      document.removeEventListener("visibilitychange", sync);
      events?.close();
    };
  }, [url]);
  if (snapshot?.diagram) {
    if (isInteractiveDiagram(snapshot.diagram)) {
      return <LazyParametricCanvas key={snapshot.revision} diagram={snapshot.diagram} />;
    }
    return <Figure key={snapshot.revision} diagram={snapshot.diagram} />;
  }
  if (snapshot && empty) return empty({ withdrawn: hadDiagram });
  return null;
}

export function LiveIllustration({
  question,
  pageId,
  empty,
}: {
  question?: { source: DataSourceMode; questionId: string };
  pageId?: string;
  empty?: (state: { withdrawn: boolean }) => ReactNode;
}) {
  const query = pageId
    ? "?" + new URLSearchParams({ pageId })
    : question
      ? "?" + new URLSearchParams(question)
      : "";
  return (
    <Stream key={query} url={serviceOrigin + "/api/practice/illustration" + query} empty={empty} />
  );
}
