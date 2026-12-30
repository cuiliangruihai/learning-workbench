import React from "react";

export type SpotKind = "linear-algebra" | "calculus" | "probability" | "cs" | "blocks";

export function detectSpotKind(id: string, title: string): SpotKind {
  const key = `${id} ${title}`;
  if (/linear|线代|线性代数|矩阵|向量/.test(key)) return "linear-algebra";
  if (/prob|stat|概率|数理统计|统计|分布|方差|期望|贝叶斯|随机/.test(key)) return "probability";
  if (/calc|微积分|高数|高等数学|极限|积分|导数|微分/.test(key)) return "calculus";
  if (/cs|408|os|algo|计算机|操作系统|数据结构|算法|网络|组成|软件/.test(key)) return "cs";
  return "blocks";
}

interface SubjectSpotSvgProps {
  id: string;
  title: string;
}

/**
 * Editorial hand-drawn chalk-line spot illustration with a single flat terracotta accent.
 * Uses organic wobbly Bézier paths and rounded monoline strokes (no gradients or shadows).
 */
export const SubjectSpotSvg: React.FC<SubjectSpotSvgProps> = ({ id, title }) => {
  const kind = detectSpotKind(id, title);
  const rawId = React.useId();
  const filterId = `pw-chalk-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`;

  return (
    <svg
      className="pw-rm-spot-svg"
      data-testid="subject-spot-svg"
      data-kind={kind}
      viewBox="0 0 144 112"
      fill="none"
      aria-hidden="true"
    >
      <defs>
        <filter id={filterId} x="-12%" y="-12%" width="124%" height="124%">
          <feTurbulence
            type="fractalNoise"
            baseFrequency="0.068"
            numOctaves="2"
            seed="5"
            result="noise"
          />
          <feDisplacementMap
            in="SourceGraphic"
            in2="noise"
            scale="1.35"
            xChannelSelector="R"
            yChannelSelector="G"
          />
        </filter>
      </defs>
      <g filter={`url(#${filterId})`}>
        {kind === "linear-algebra" ? (
          <>
            {/* Loose hand-sketched sheared grid (behind solid terracotta cell) */}
            <path
              d="M 13 92.2 C 30 88.2, 52 84.4, 73 79.4 C 92 75.2, 108 71.2, 127 67.6"
              stroke="var(--pw-ink)"
              strokeWidth="2.1"
              strokeLinecap="round"
              opacity="0.72"
            />
            <path
              d="M 24 68.8 C 44 65.2, 66 60.4, 88 55.6 C 104 52, 118 48.8, 132 45.6"
              stroke="var(--pw-ink)"
              strokeWidth="2.0"
              strokeLinecap="round"
              opacity="0.65"
            />
            <path
              d="M 38 46.8 C 56 42.8, 76 39.2, 95 35.6 C 110 32.8, 122 30.2, 134 27.8"
              stroke="var(--pw-ink)"
              strokeWidth="2.0"
              strokeLinecap="round"
              opacity="0.65"
            />
            <path
              d="M 33.4 99.6 C 39.2 86.2, 46.4 71.2, 53.6 55.4 C 59.8 42.2, 65.4 29.8, 71.4 17.6"
              stroke="var(--pw-ink)"
              strokeWidth="2.1"
              strokeLinecap="round"
              opacity="0.72"
            />
            <path
              d="M 62.6 93.4 C 69.2 79, 76.2 63.4, 83.4 48.4 C 89.2 35.8, 94.2 25.4, 99.8 14.6"
              stroke="var(--pw-ink)"
              strokeWidth="2.0"
              strokeLinecap="round"
              opacity="0.65"
            />
            <path
              d="M 88.4 86.6 C 95.2 72.2, 102.2 57.6, 108.8 43.2 C 114.2 31.8, 118.4 22.6, 123 13.2"
              stroke="var(--pw-ink)"
              strokeWidth="2.0"
              strokeLinecap="round"
              opacity="0.65"
            />
            {/* Slightly imperfect solid terracotta unit parallelogram */}
            <path
              d="M 40.2 86.2 C 57.5 82.8, 76.2 78.6, 93.8 74.8 C 100.4 60.4, 106.2 46.8, 112.4 32.4 C 95.2 35.8, 77.4 39.2, 59.8 42.2 C 53.2 56.6, 46.8 71.8, 40.2 86.2 Z"
              fill="var(--pw-accent)"
            />
            {/* Bold hand-drawn basis vector arrows */}
            <path
              d="M 40.4 86 C 55.6 83.2, 73.2 79.4, 91.2 75.4"
              stroke="var(--pw-ink)"
              strokeWidth="3"
              strokeLinecap="round"
            />
            <path
              d="M 82.8 70.6 C 86.2 72.4, 89.6 73.8, 92.8 74.8 C 89.8 77.2, 87.6 79.4, 85.2 82.2"
              stroke="var(--pw-ink)"
              strokeWidth="2.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d="M 40.4 85.8 C 46.6 71.6, 53.2 57.2, 59.4 43.6"
              stroke="var(--pw-ink)"
              strokeWidth="3"
              strokeLinecap="round"
            />
            <path
              d="M 52.2 49 C 55.2 46.2, 57.8 43.8, 60.1 41.6 C 61.2 44.8, 62.4 48.2, 64 51.2"
              stroke="var(--pw-ink)"
              strokeWidth="2.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            {/* Imperfect hand-drawn open origin ring */}
            <path
              d="M 44.8 85.8 C 45 88.6, 42.6 90.6, 39.8 90.4 C 37.2 90.2, 35.4 88.1, 35.7 85.6 C 36 83, 38.2 81.2, 40.8 81.4 C 43.4 81.7, 44.6 83.4, 44.8 85.8 Z"
              fill="var(--pw-spot-bg, var(--pw-surface))"
              stroke="var(--pw-ink)"
              strokeWidth="2.7"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </>
        ) : kind === "calculus" ? (
          <>
            {/* Single solid terracotta Riemann area slice */}
            <path
              d="M 56.6 86.2 C 56.4 74.8, 57 63.4, 57.2 52.6 C 66.8 46.8, 77.6 42.2, 89.2 39.2 C 89.6 54.4, 88.6 70.2, 89 86.2 C 78.4 86.8, 67.2 85.6, 56.6 86.2 Z"
              fill="var(--pw-accent)"
            />
            {/* Hand-drawn x and y axes with loose arrowheads */}
            <path
              d="M 15.6 86.6 C 46 86.2, 88 86.8, 128 85.6"
              stroke="var(--pw-ink)"
              strokeWidth="2.7"
              strokeLinecap="round"
            />
            <path
              d="M 121.2 80.6 C 123.6 82.4, 126.2 84.2, 128.8 85.6 C 126.2 87.2, 123.6 89, 121.4 90.8"
              stroke="var(--pw-ink)"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d="M 28.4 97.6 C 27.8 74, 28.2 44, 27.4 16.4"
              stroke="var(--pw-ink)"
              strokeWidth="2.7"
              strokeLinecap="round"
            />
            <path
              d="M 22.6 23.2 C 24.4 20.6, 26 18, 27.5 15.4 C 29.2 18, 30.8 20.4, 32.6 22.8"
              stroke="var(--pw-ink)"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            {/* Small hand-drawn interval ticks below the slice */}
            <path
              d="M 56.8 86.2 C 56.6 88.2, 57 90, 56.8 91.6"
              stroke="var(--pw-ink)"
              strokeWidth="2.3"
              strokeLinecap="round"
            />
            <path
              d="M 88.8 86.2 C 89.1 88.2, 88.6 90, 88.9 91.6"
              stroke="var(--pw-ink)"
              strokeWidth="2.3"
              strokeLinecap="round"
            />
            {/* Flowing hand-drawn concave-down curve (clear separation from tangent) */}
            <path
              d="M 21.5 83.2 C 34 73.2, 46 58.6, 62 49.4 C 76 41.2, 95 36.8, 121.8 35.8"
              stroke="var(--pw-ink)"
              strokeWidth="3.0"
              strokeLinecap="round"
            />
            {/* Sketched dashed tangent line clearly lifting off both sides */}
            <path
              d="M 41.8 59.6 C 62 48.8, 82.8 38.4, 104.2 28.4"
              stroke="var(--pw-ink)"
              strokeWidth="2.1"
              strokeLinecap="round"
              strokeDasharray="4.5 5.4"
            />
            {/* Imperfect open tangency circle */}
            <path
              d="M 76.8 42.6 C 76.9 45.4, 74.6 47.4, 71.8 47.2 C 69.2 47, 67.2 45, 67.5 42.3 C 67.8 39.8, 69.9 37.8, 72.6 38 C 75.2 38.2, 76.7 40.2, 76.8 42.6 Z"
              fill="var(--pw-spot-bg, var(--pw-surface))"
              stroke="var(--pw-ink)"
              strokeWidth="2.7"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </>
        ) : kind === "probability" ? (
          <>
            {/* Center tall solid terracotta histogram bar (mode) */}
            <path
              d="M 62 88.2 C 61.6 70.4, 62.2 51.2, 62.4 33.8 C 69 33.4, 75.6 34, 81.8 33.4 C 82.2 50.8, 81.6 70, 82 88.2 C 75.4 88.8, 68.6 88, 62 88.2 Z"
              fill="var(--pw-accent)"
            />
            {/* Flanking hand-drawn histogram bars (clear of the arching bell curve) */}
            <path
              d="M 22.8 88.2 C 22.4 84.8, 22.8 81.8, 23 79.4 C 28.4 79, 33.4 79.6, 38.2 79.2 C 38.6 82.2, 38.2 85.2, 38.4 88.2"
              stroke="var(--pw-ink)"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d="M 41.8 88.2 C 41.4 77.6, 42 66.8, 42.2 56.8 C 47.6 56.4, 53.4 57, 58.6 56.4 C 59 66.8, 58.4 77.8, 58.6 88.2"
              stroke="var(--pw-ink)"
              strokeWidth="2.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d="M 85.6 88.2 C 85.2 78.6, 85.8 68.8, 86 59.6 C 91.2 59.2, 96.8 59.8, 102.2 59.2 C 102.6 68.8, 102 78.8, 102.2 88.2"
              stroke="var(--pw-ink)"
              strokeWidth="2.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d="M 105.8 88.2 C 105.4 85.2, 105.8 82.2, 106 80 C 111.2 79.6, 116.4 80.2, 121.2 79.8 C 121.6 82.6, 121.2 85.4, 121.4 88.2"
              stroke="var(--pw-ink)"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            {/* Hand-drawn baseline */}
            <path
              d="M 12.4 89.2 C 46 88.8, 92 89.4, 132 88.4"
              stroke="var(--pw-ink)"
              strokeWidth="2.8"
              strokeLinecap="round"
            />
            {/* Expressive hand-sketched bell curve floating cleanly above all bars */}
            <path
              d="M 15.2 76.8 C 28.8 74.2, 37.6 61.8, 46.8 43.2 C 54.4 28.2, 62.2 18.8, 72.2 18.4 C 82.2 18, 89.6 28.4, 97.6 43.8 C 106.4 61.2, 115.6 74, 129.2 76.6"
              stroke="var(--pw-ink)"
              strokeWidth="3.0"
              strokeLinecap="round"
            />
          </>
        ) : kind === "cs" ? (
          <>
            {/* Active terracotta stacked node */}
            <path
              d="M 78.2 25.4 C 92.6 24.8, 108.4 25.4, 121.2 26 C 121.8 34.8, 121.2 43.2, 120.8 51.6 C 106.4 52.2, 91.8 51.6, 78.4 51.2 C 77.8 42.4, 78.2 34, 78.2 25.4 Z"
              fill="var(--pw-accent)"
            />
            {/* Hand-drawn nodes */}
            <path
              d="M 22.4 43.2 C 36.8 42.6, 51.6 43.2, 64.4 43.4 C 64.8 52.2, 64.4 60.2, 64 68.2 C 49.8 68.8, 35.8 68.2, 22.6 67.8 C 22 59.6, 22.4 51.4, 22.4 43.2 Z"
              stroke="var(--pw-ink)"
              strokeWidth="2.7"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d="M 78.2 63.8 C 92.6 63.4, 108 63.8, 121.2 64.2 C 121.6 73, 121.2 81.2, 120.8 89.2 C 106.6 89.8, 92.2 89.2, 78.4 88.8 C 77.8 80.2, 78.2 72.2, 78.2 63.8 Z"
              stroke="var(--pw-ink)"
              strokeWidth="2.7"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d="M 64.6 51.4 C 69.8 47.6, 73 43.4, 77.8 39"
              stroke="var(--pw-ink)"
              strokeWidth="2.6"
              strokeLinecap="round"
            />
            <path
              d="M 64.6 60 C 69.8 65.4, 73.2 71.2, 77.8 76.2"
              stroke="var(--pw-ink)"
              strokeWidth="2.6"
              strokeLinecap="round"
            />
            <path
              d="M 33.4 55.8 C 40.4 55.4, 47.2 56, 53.8 55.6"
              stroke="var(--pw-ink)"
              strokeWidth="2.4"
              strokeLinecap="round"
            />
            <path
              d="M 88.8 76.6 C 95.8 76.2, 103.4 76.8, 110.2 76.4"
              stroke="var(--pw-ink)"
              strokeWidth="2.4"
              strokeLinecap="round"
            />
          </>
        ) : (
          <>
            {/* Tilted terracotta brick settling onto the hand-drawn stack */}
            <path
              d="M 68.4 23.2 C 81.6 27.6, 94.6 32.2, 107.6 36.2 C 105.2 43.4, 102.6 50.4, 99.8 57.6 C 86.8 53.4, 73.8 49, 61.2 44.6 C 63.6 37.6, 66.2 30.4, 68.4 23.2 Z"
              fill="var(--pw-accent)"
            />
            {/* Hand-drawn stepped bricks */}
            <path
              d="M 24.4 73.6 C 39.2 73, 54.4 73.6, 69.2 73.2 C 69.6 80.8, 69 88.2, 69.2 95.8 C 54.2 96.4, 39.4 95.8, 24.6 95.4 C 24 88, 24.6 80.8, 24.4 73.6 Z"
              stroke="var(--pw-ink)"
              strokeWidth="2.7"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d="M 69.2 73.2 C 84.8 73, 100.6 73.4, 116.2 73.2 C 116.6 80.8, 116 88.2, 116.2 95.8 C 100.6 96.2, 85 95.8, 69.2 95.8"
              stroke="var(--pw-ink)"
              strokeWidth="2.7"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d="M 44.6 52.8 C 58.6 52.4, 72.8 53, 86.8 52.6 C 87.2 59.6, 86.6 66.4, 86.8 73.2 C 72.6 73.6, 58.6 73, 44.8 73.2 C 44.2 66.4, 44.8 59.6, 44.6 52.8 Z"
              stroke="var(--pw-ink)"
              strokeWidth="2.7"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d="M 86.8 52.6 C 99.6 52.4, 112.4 53, 124.8 52.8 C 125.2 59.8, 124.6 66.4, 124.8 73.4 C 112.4 73.8, 99.6 73.2, 86.8 73.2"
              stroke="var(--pw-ink)"
              strokeWidth="2.7"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            {/* Subtle hand-sketched motion dash */}
            <path
              d="M 48.4 23.6 C 54.4 20.4, 60.2 20, 65.2 21.2"
              stroke="var(--pw-ink)"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeDasharray="3.8 4.6"
              opacity="0.75"
            />
          </>
        )}
      </g>
    </svg>
  );
};
