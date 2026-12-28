import { useEffect, useState } from "react";
import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { serviceOrigin } from "@/contracts/serviceOrigin";
import type { DataSourceMode } from "@/practice/types";
import "./illustration.css";

type Point = { x: number; y: number };
type Mark = { color?: "ink" | "muted" | "blue" | "orange" | "green" } & (
  | (Point & { kind: "text"; text: string })
  | { kind: "line"; points: Point[]; dashed?: boolean; arrow?: boolean }
  | (Point & { kind: "ellipse"; rx: number; ry: number; fill?: boolean })
  | (Point & { kind: "rect"; width: number; height: number; fill?: boolean })
);
interface Diagram {
  title: string;
  base?: Mark[];
  slider?: string;
  frames: { label: string; caption: string; marks: Mark[] }[];
}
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

function Figure({ diagram }: { diagram: Diagram }) {
  const [index, setIndex] = useState(0);
  const { title, frames, slider } = diagram;
  const frame = frames[index];
  return (
    <details open className="mw-figure" onKeyDown={(e) => e.stopPropagation()}>
      <summary>
        <strong>{title}</strong>
        <ChevronDown size={16} aria-hidden="true" />
      </summary>
      <figure>
        <svg viewBox="0 0 400 200" role="img" aria-label={title + " · " + frame.label}>
          {diagram.base?.map((mark, i) => (
            <Shape key={i} mark={mark} />
          ))}
          {frame.marks.map((mark, i) => (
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
                value={index}
                aria-valuetext={frame.label}
                onChange={(e) => setIndex(e.target.valueAsNumber)}
              />
            </label>
            <output>{frame.label}</output>
            <button
              type="button"
              aria-label="上一步"
              onClick={() => setIndex(index - 1)}
              disabled={!index}
            >
              <ChevronLeft size={16} />
            </button>
            <button
              type="button"
              aria-label="下一步"
              onClick={() => setIndex(index + 1)}
              disabled={index === frames.length - 1}
            >
              <ChevronRight size={16} />
            </button>
          </div>
        ) : (
          <div role="group" aria-label="切换图解步骤" className="mw-figure-steps">
            {frames.map((item, i) => (
              <button key={i} type="button" aria-pressed={i === index} onClick={() => setIndex(i)}>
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

function Stream({ url }: { url: string }) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  useEffect(() => {
    if (typeof EventSource === "undefined") return;
    let events: EventSource | undefined;
    function sync() {
      events?.close();
      if (document.hidden) return;
      events = new EventSource(url);
      events.onmessage = (event) => setSnapshot(JSON.parse(event.data));
    }
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => {
      document.removeEventListener("visibilitychange", sync);
      events?.close();
    };
  }, [url]);
  return snapshot?.diagram ? <Figure key={snapshot.revision} diagram={snapshot.diagram} /> : null;
}

export function LiveIllustration({
  question,
}: {
  question?: { source: DataSourceMode; questionId: string };
}) {
  const query = question ? "?" + new URLSearchParams(question) : "";
  return <Stream key={query} url={serviceOrigin + "/api/practice/illustration" + query} />;
}
