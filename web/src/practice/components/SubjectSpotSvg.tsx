import React from "react";

type SpotKind = "linear-algebra" | "calculus" | "cs" | "blocks";

function detectSpotKind(id: string, title: string): SpotKind {
  const key = `${id} ${title}`;
  if (/linear|线代|线性代数|矩阵|向量/.test(key)) return "linear-algebra";
  if (/calc|math|微积分|高数|数学|极限|积分|导数|概率/.test(key)) return "calculus";
  if (/cs|408|os|algo|计算机|操作系统|数据结构|算法|网络|组成|软件/.test(key)) return "cs";
  return "blocks";
}

interface SubjectSpotSvgProps {
  id: string;
  title: string;
}

/** Editorial monochrome chalk-line spot illustration with one terracotta accent shape. */
export const SubjectSpotSvg: React.FC<SubjectSpotSvgProps> = ({ id, title }) => {
  const kind = detectSpotKind(id, title);

  return (
    <svg
      className="pw-rm-spot-svg"
      data-testid="subject-spot-svg"
      data-kind={kind}
      viewBox="0 0 140 108"
      fill="none"
      aria-hidden="true"
    >
      {kind === "linear-algebra" ? (
        <>
          {/* Hand-drawn transformed grid frame (behind solid terracotta cell) */}
          <path
            d="M 16 89 C 48 82.6, 86 74.8, 122 68"
            stroke="var(--pw-ink)"
            strokeWidth="2"
            strokeLinecap="round"
            opacity="0.58"
          />
          <path
            d="M 27 66 C 58 59.8, 94 52.8, 130 46"
            stroke="var(--pw-ink)"
            strokeWidth="1.9"
            strokeLinecap="round"
            opacity="0.52"
          />
          <path
            d="M 38 45 C 68 39, 101 33, 132 27.5"
            stroke="var(--pw-ink)"
            strokeWidth="1.9"
            strokeLinecap="round"
            opacity="0.52"
          />
          <path
            d="M 34 96 C 46 70, 58 45, 70 20"
            stroke="var(--pw-ink)"
            strokeWidth="2"
            strokeLinecap="round"
            opacity="0.58"
          />
          <path
            d="M 62 90 C 74 64, 86 39, 98 15"
            stroke="var(--pw-ink)"
            strokeWidth="1.9"
            strokeLinecap="round"
            opacity="0.52"
          />
          <path
            d="M 86 85 C 98 59, 110 34, 121 11"
            stroke="var(--pw-ink)"
            strokeWidth="1.9"
            strokeLinecap="round"
            opacity="0.52"
          />
          {/* Single solid terracotta transformed unit parallelogram */}
          <path
            d="M 41 84 C 57 80.5, 74 77.2, 91 74 C 98 59.5, 104 45.5, 111 31.5 C 94 35, 77 38, 60 41 C 53.5 55.5, 47.2 69.8, 41 84 Z"
            fill="var(--pw-accent)"
          />
          {/* Crisp basis vector arrows framing the terracotta cell */}
          <path
            d="M 41 84 C 57 80.6, 73 77.4, 89.5 74.2"
            stroke="var(--pw-ink)"
            strokeWidth="2.6"
            strokeLinecap="round"
          />
          <path
            d="M 82 70.5 C 85.2 72.2, 88 73.2, 91 74 C 88.2 76.2, 85.8 78.2, 83.2 80.5"
            stroke="var(--pw-ink)"
            strokeWidth="2.3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M 41 84 C 47.4 69.5, 53.5 55.6, 59.5 42"
            stroke="var(--pw-ink)"
            strokeWidth="2.6"
            strokeLinecap="round"
          />
          <path
            d="M 52.8 46.5 C 55.6 44.2, 58 42.2, 60.2 40.2 C 60.8 43.4, 61.5 46.4, 62.6 49.4"
            stroke="var(--pw-ink)"
            strokeWidth="2.3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {/* Hand-drawn origin dot */}
          <circle
            cx="41"
            cy="84"
            r="4.2"
            fill="var(--pw-surface)"
            stroke="var(--pw-ink)"
            strokeWidth="2.2"
          />
        </>
      ) : kind === "calculus" ? (
        <>
          {/* Single terracotta area slice under the curve */}
          <path d="M 58 84 L 58 58 C 66 49, 76 42, 86 38 L 86 84 Z" fill="var(--pw-accent)" />
          {/* Axes */}
          <path
            d="M 22 84 C 54 84, 92 84.4, 124 83.6"
            stroke="var(--pw-ink)"
            strokeWidth="2.2"
            strokeLinecap="round"
          />
          <path
            d="M 32 94 C 31.8 68, 32.2 42, 32 18"
            stroke="var(--pw-ink)"
            strokeWidth="2.2"
            strokeLinecap="round"
          />
          {/* Curve */}
          <path
            d="M 24 81 C 42 78, 52 64, 68 48 C 82 34, 100 28, 122 25"
            stroke="var(--pw-ink)"
            strokeWidth="2.5"
            strokeLinecap="round"
          />
          {/* Tangent line & point */}
          <path
            d="M 46 72 C 66 52, 84 36, 104 20"
            stroke="var(--pw-ink)"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeDasharray="4 4"
          />
          <circle
            cx="72"
            cy="44.5"
            r="4.5"
            fill="var(--pw-surface)"
            stroke="var(--pw-ink)"
            strokeWidth="2.2"
          />
        </>
      ) : kind === "cs" ? (
        <>
          {/* Active terracotta stacked node */}
          <path
            d="M 76 28 C 90 27.6, 106 28, 118 28.4 C 118.4 37, 118 45, 117.6 53 C 104 53.4, 89 53, 76 52.6 C 75.6 44, 76 36, 76 28 Z"
            fill="var(--pw-accent)"
          />
          {/* Hand-drawn nodes */}
          <path
            d="M 24 44 C 38 43.6, 52 44, 64 44.2 C 64.2 52.6, 64 60, 63.6 67 C 50 67.4, 37 67, 24 66.8 C 23.6 59, 24 51, 24 44 Z"
            stroke="var(--pw-ink)"
            strokeWidth="2.2"
            strokeLinejoin="round"
          />
          <path
            d="M 76 64 C 90 63.8, 105 64, 118 64.2 C 118.2 72.5, 118 80, 117.8 87.5 C 104 88, 90 87.6, 76 87.4 C 75.6 79, 76 72, 76 64 Z"
            stroke="var(--pw-ink)"
            strokeWidth="2.2"
            strokeLinejoin="round"
          />
          <path
            d="M 64 52 C 69 49, 71 45, 76 41"
            stroke="var(--pw-ink)"
            strokeWidth="2.1"
            strokeLinecap="round"
          />
          <path
            d="M 64 59 C 69 64, 71 70, 76 75"
            stroke="var(--pw-ink)"
            strokeWidth="2.1"
            strokeLinecap="round"
          />
          <path
            d="M 34 55.5 L 54 55.5"
            stroke="var(--pw-ink)"
            strokeWidth="1.9"
            strokeLinecap="round"
          />
          <path
            d="M 86 75.8 L 107 75.8"
            stroke="var(--pw-ink)"
            strokeWidth="1.9"
            strokeLinecap="round"
          />
        </>
      ) : (
        <>
          {/* Tilted terracotta block settling into the stack */}
          <path d="M 68 25 L 106 37 L 99 57 L 61 45 Z" fill="var(--pw-accent)" />
          {/* Hand-drawn stepped blocks */}
          <path
            d="M 28 73 C 42 72.6, 56 73, 70 72.8 L 70 94 L 28 94 Z"
            stroke="var(--pw-ink)"
            strokeWidth="2.2"
            strokeLinejoin="round"
          />
          <path
            d="M 70 72.8 L 114 73 L 114 94 L 70 94 Z"
            stroke="var(--pw-ink)"
            strokeWidth="2.2"
            strokeLinejoin="round"
          />
          <path
            d="M 46 53 L 86 52.8 L 86 72.8 L 46 72.8 Z"
            stroke="var(--pw-ink)"
            strokeWidth="2.2"
            strokeLinejoin="round"
          />
          <path
            d="M 86 52.8 L 122 53 L 122 73 L 86 72.8 Z"
            stroke="var(--pw-ink)"
            strokeWidth="2.2"
            strokeLinejoin="round"
          />
          {/* Gentle motion line above the brick */}
          <path
            d="M 52 24 C 58 21, 64 21, 69 22"
            stroke="var(--pw-ink)"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeDasharray="3 4"
            opacity="0.7"
          />
        </>
      )}
    </svg>
  );
};
