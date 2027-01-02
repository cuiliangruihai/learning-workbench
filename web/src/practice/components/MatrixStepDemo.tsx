import React, { useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

type CellCoord = { r: 0 | 1; c: 0 | 1 };
type OrderMode = "AB" | "BA";

const SUB_A: [[number, number], [number, number]] = [
  [2, 1],
  [1, -1],
];
const SUB_B: [[number, number], [number, number]] = [
  [1, 2],
  [3, -1],
];

const EX_A: [[number, number], [number, number]] = [
  [1, 1],
  [-1, -1],
];
const EX_B: [[number, number], [number, number]] = [
  [1, -1],
  [-1, 1],
];

const CELLS: CellCoord[] = [
  { r: 0, c: 0 },
  { r: 0, c: 1 },
  { r: 1, c: 0 },
  { r: 1, c: 1 },
];

function fmtSigned(n: number): string {
  return n < 0 ? `(${n})` : String(n);
}

function fmtTerm(coeff: number, variable: string, isFirst: boolean): string {
  const abs = Math.abs(coeff);
  const mag = abs === 1 ? variable : `${abs}${variable}`;
  if (isFirst) return coeff < 0 ? `−${mag}` : mag;
  return coeff < 0 ? ` − ${mag}` : ` + ${mag}`;
}

function matMul2(
  left: [[number, number], [number, number]],
  right: [[number, number], [number, number]],
): [[number, number], [number, number]] {
  return [
    [
      left[0][0] * right[0][0] + left[0][1] * right[1][0],
      left[0][0] * right[0][1] + left[0][1] * right[1][1],
    ],
    [
      left[1][0] * right[0][0] + left[1][1] * right[1][0],
      left[1][0] * right[0][1] + left[1][1] * right[1][1],
    ],
  ];
}

interface MatrixBracketProps {
  label?: string;
  values: [[number, number], [number, number]];
  activeRow?: 0 | 1 | null;
  activeCol?: 0 | 1 | null;
  activeCell?: CellCoord | null;
  onSelectCell?: (cell: CellCoord) => void;
  ariaLabel: string;
}

const MatrixBracket: React.FC<MatrixBracketProps> = ({
  label,
  values,
  activeRow = null,
  activeCol = null,
  activeCell = null,
  onSelectCell,
  ariaLabel,
}) => {
  return (
    <div className="pw-mx-wrap" role="group" aria-label={ariaLabel}>
      {label ? <span className="pw-mx-name">{label}</span> : null}
      <div className="pw-mx-grid">
        {([0, 1] as const).map((r) =>
          ([0, 1] as const).map((c) => {
            const val = values[r][c];
            const isRow = activeRow === r;
            const isCol = activeCol === c;
            const isCell = activeCell?.r === r && activeCell?.c === c;
            const classes = [
              "pw-mx-cell",
              isRow ? "is-row" : "",
              isCol ? "is-col" : "",
              isCell ? "is-cell" : "",
              onSelectCell ? "is-interactive" : "",
            ]
              .filter(Boolean)
              .join(" ");

            if (onSelectCell) {
              return (
                <button
                  key={`${r}-${c}`}
                  type="button"
                  className={classes}
                  aria-pressed={isCell}
                  aria-label={`${ariaLabel} 第 ${r + 1} 行第 ${c + 1} 列，值 ${val}`}
                  onClick={() => onSelectCell({ r, c })}
                >
                  {val}
                </button>
              );
            }
            return (
              <span key={`${r}-${c}`} className={classes}>
                {val}
              </span>
            );
          }),
        )}
      </div>
    </div>
  );
};

export const MatrixStepDemo: React.FC = () => {
  const [subIdx, setSubIdx] = useState(0);
  const [order, setOrder] = useState<OrderMode>("AB");
  const [exCell, setExCell] = useState<CellCoord>({ r: 0, c: 0 });

  const cell = CELLS[subIdx];
  const subC = matMul2(SUB_A, SUB_B);
  const rowA = SUB_A[cell.r];
  const colB: [number, number] = [SUB_B[0][cell.c], SUB_B[1][cell.c]];
  const prod = subC[cell.r][cell.c];

  const exLeft = order === "AB" ? EX_A : EX_B;
  const exRight = order === "AB" ? EX_B : EX_A;
  const exRes = matMul2(exLeft, exRight);
  const exRow = exLeft[exCell.r];
  const exCol: [number, number] = [exRight[0][exCell.c], exRight[1][exCell.c]];
  const exVal = exRes[exCell.r][exCell.c];

  const yVar = cell.r === 0 ? "y₁" : "y₂";
  const xVar = cell.c === 0 ? "x₁" : "x₂";

  return (
    <div className="pw-mx-demo" data-testid="matrix-step-demo" lang="zh-CN">
      <section className="pw-mx-stage" aria-label="代入与左行乘右列对照">
        <div className="pw-mx-head">
          <h3>讲解</h3>
          <div className="pw-mx-steps" role="group" aria-label="选择结果格">
            <button
              type="button"
              className="pw-mx-arrow"
              aria-label="上一格"
              onClick={() => setSubIdx((i) => (i + 3) % 4)}
            >
              <ChevronLeft size={14} />
            </button>
            {CELLS.map((pos, idx) => (
              <button
                key={`${pos.r}-${pos.c}`}
                type="button"
                className={`pw-mx-step-pill ${idx === subIdx ? "is-active" : ""}`}
                aria-pressed={idx === subIdx}
                onClick={() => setSubIdx(idx)}
              >
                ({pos.r + 1},{pos.c + 1})
              </button>
            ))}
            <button
              type="button"
              className="pw-mx-arrow"
              aria-label="下一格"
              onClick={() => setSubIdx((i) => (i + 1) % 4)}
            >
              <ChevronRight size={14} />
            </button>
          </div>
        </div>

        <div className="pw-mx-sub-strip" aria-label="对应的两步代入">
          <span className="pw-mx-sub-item is-row">
            {yVar} = <b>{fmtTerm(rowA[0], "u₁", true)}</b>
            <b>{fmtTerm(rowA[1], "u₂", false)}</b>
          </span>
          <span className="pw-mx-sub-sep">代入</span>
          <span className="pw-mx-sub-item is-col">
            u₁ 中 {xVar} 系数 <b>{colB[0]}</b>，u₂ 中 {xVar} 系数 <b>{colB[1]}</b>
          </span>
        </div>

        <div className="pw-mx-equation">
          <MatrixBracket values={SUB_A} activeRow={cell.r} ariaLabel="左矩阵" />
          <span className="pw-mx-op" aria-hidden="true">
            ×
          </span>
          <MatrixBracket values={SUB_B} activeCol={cell.c} ariaLabel="右矩阵" />
          <span className="pw-mx-op" aria-hidden="true">
            =
          </span>
          <MatrixBracket
            values={subC}
            activeCell={cell}
            onSelectCell={(next) => setSubIdx(next.r * 2 + next.c)}
            ariaLabel="结果矩阵"
          />
        </div>

        <div className="pw-mx-calc" aria-live="polite">
          <span className="pw-mx-chip is-row">{fmtSigned(rowA[0])}</span>
          <span className="pw-mx-op-sm">×</span>
          <span className="pw-mx-chip is-col">{fmtSigned(colB[0])}</span>
          <span className="pw-mx-op-sm">+</span>
          <span className="pw-mx-chip is-row">{fmtSigned(rowA[1])}</span>
          <span className="pw-mx-op-sm">×</span>
          <span className="pw-mx-chip is-col">{fmtSigned(colB[1])}</span>
          <span className="pw-mx-op-sm">=</span>
          <span className="pw-mx-chip is-cell">{prod}</span>
          <span className="pw-mx-origin">
            （即 {yVar} 里 {xVar} 的系数）
          </span>
        </div>
      </section>

      <section className="pw-mx-stage is-example" aria-label="AB 与 BA 对照">
        <div className="pw-mx-head">
          <h3>基础例题</h3>
          <div className="pw-mx-toggle" role="group" aria-label="切换乘法顺序">
            <button
              type="button"
              className={`pw-mx-step-pill ${order === "AB" ? "is-active" : ""}`}
              aria-pressed={order === "AB"}
              onClick={() => setOrder("AB")}
            >
              AB
            </button>
            <button
              type="button"
              className={`pw-mx-step-pill ${order === "BA" ? "is-active" : ""}`}
              aria-pressed={order === "BA"}
              onClick={() => setOrder("BA")}
            >
              BA
            </button>
          </div>
        </div>

        <div className="pw-mx-equation">
          <MatrixBracket
            label={order === "AB" ? "A" : "B"}
            values={exLeft}
            activeRow={exCell.r}
            ariaLabel={`例题左矩阵 ${order === "AB" ? "A" : "B"}`}
          />
          <span className="pw-mx-op" aria-hidden="true">
            ×
          </span>
          <MatrixBracket
            label={order === "AB" ? "B" : "A"}
            values={exRight}
            activeCol={exCell.c}
            ariaLabel={`例题右矩阵 ${order === "AB" ? "B" : "A"}`}
          />
          <span className="pw-mx-op" aria-hidden="true">
            =
          </span>
          <MatrixBracket
            label={order}
            values={exRes}
            activeCell={exCell}
            onSelectCell={setExCell}
            ariaLabel={`例题结果 ${order}`}
          />
        </div>

        <div className="pw-mx-calc" aria-live="polite">
          <span className="pw-mx-chip is-row">{fmtSigned(exRow[0])}</span>
          <span className="pw-mx-op-sm">×</span>
          <span className="pw-mx-chip is-col">{fmtSigned(exCol[0])}</span>
          <span className="pw-mx-op-sm">+</span>
          <span className="pw-mx-chip is-row">{fmtSigned(exRow[1])}</span>
          <span className="pw-mx-op-sm">×</span>
          <span className="pw-mx-chip is-col">{fmtSigned(exCol[1])}</span>
          <span className="pw-mx-op-sm">=</span>
          <span className="pw-mx-chip is-cell">{exVal}</span>
          <span className="pw-mx-origin">
            {order === "AB" ? "非零 × 非零 = 零矩阵（消去律失效）" : "换序结果不同（交换律失效）"}
          </span>
        </div>
      </section>
    </div>
  );
};
