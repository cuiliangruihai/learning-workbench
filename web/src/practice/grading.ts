import type {
  ChoicePayload,
  FillPayload,
  GradeDetail,
  GradeResult,
  JudgePayload,
  QuestionType,
} from "./types";

export const QUESTION_TYPES: QuestionType[] = ["choice", "fill", "qa"];

export const QUESTION_TYPE_LABELS: Record<QuestionType, string> = {
  choice: "选择题",
  judge: "选择题",
  fill: "填空题",
  qa: "大题",
};

function normalizeToken(raw: string): string {
  return raw
    .trim()
    .replace(/^`+|`+$/g, "")
    .replace(/^['"]|['"]$/g, "")
    .replace(/\(\)\s*$/, "")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function stripParens(raw: string): string {
  return raw
    .replace(/（[^）]*）|\([^)]*\)/g, "")
    .trim()
    .replace(/^`+|`+$/g, "")
    .replace(/\(\)\s*$/, "")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

export function matchTextAnswer(userValue: string, expected: string): boolean {
  const u = normalizeToken(userValue);
  if (!u) return false;
  const candidates = expected
    .split(/[/／|]|或/)
    .map((s) => s.trim())
    .filter(Boolean);

  for (const cand of [expected, ...candidates]) {
    if (u === normalizeToken(cand)) return true;
    const strippedCand = stripParens(cand);
    const strippedUser = stripParens(userValue);
    if (strippedCand && strippedUser && strippedUser === strippedCand) return true;
    const parenMatch = cand.match(/[（(]([^）)]+)[）)]/);
    if (parenMatch && u === normalizeToken(parenMatch[1])) return true;
  }
  return false;
}

export function gradeChoice(payload: ChoicePayload, selectedKeys: string[]): GradeResult {
  const expected = [...new Set(payload.correctKeys.map((k) => k.toUpperCase()))].sort().join("");
  const actual = [...new Set(selectedKeys.map((k) => k.toUpperCase()))].sort().join("");
  const ok = Boolean(expected) && expected === actual;
  return {
    outcome: ok ? "correct" : "wrong",
    score: ok ? 1 : 0,
    summary: ok ? `选择 ${actual} 正确` : `你选了 ${actual || "未选"}，参考答案 ${expected}`,
  };
}

export function gradeJudge(payload: JudgePayload, picked: "对" | "错"): GradeResult {
  const ok = picked === payload.correctValue;
  return {
    outcome: ok ? "correct" : "wrong",
    score: ok ? 1 : 0,
    summary: ok
      ? `判断「${picked}」正确`
      : `你选了「${picked}」，实际为「${payload.correctValue}」`,
  };
}

export function gradeFill(
  payload: FillPayload,
  response: string[] | Record<string, string> | string,
): GradeResult {
  if (payload.variant === "inline") {
    const arr = Array.isArray(response) ? response : [];
    const details: GradeDetail[] = payload.expectedBlanks.map((exp, idx) => {
      const actual = (arr[idx] || "").trim();
      return {
        label: `空 ${idx + 1}`,
        ok: matchTextAnswer(actual, exp),
        expected: exp,
        actual,
      };
    });
    const hit = details.filter((d) => d.ok).length;
    const outcome = hit === details.length ? "correct" : hit > 0 ? "partial" : "wrong";
    return {
      outcome,
      score: details.length ? hit / details.length : 0,
      summary: `填对 ${hit} / ${details.length} 空`,
      details,
    };
  }

  if (payload.variant === "code") {
    const map =
      response && typeof response === "object" && !Array.isArray(response) ? response : {};
    const details: GradeDetail[] = payload.slots.map((slot) => {
      const actual = (map[String(slot.index)] || "").trim();
      const cleanA = actual
        .replace(/^`+|`+$/g, "")
        .replace(/;$/, "")
        .trim();
      const cleanE = slot.expected
        .replace(/^`+|`+$/g, "")
        .replace(/;$/, "")
        .trim();
      const ok = cleanA === cleanE || cleanA.replace(/\(\)$/, "") === cleanE.replace(/\(\)$/, "");
      return {
        label: slot.label,
        ok,
        expected: slot.expected,
        actual,
      };
    });
    const hit = details.filter((d) => d.ok).length;
    const outcome =
      hit === details.length
        ? "correct"
        : hit >= Math.ceil(details.length / 2)
          ? "partial"
          : "wrong";
    return {
      outcome,
      score: details.length ? hit / details.length : 0,
      summary: `填对 ${hit} / ${details.length} 处`,
      details,
    };
  }

  if (payload.variant === "output") {
    const actual = typeof response === "string" ? response : "";
    const norm = (s: string) =>
      s
        .trim()
        .replace(/^`+|`+$/g, "")
        .replace(/\r\n/g, "\n")
        .replace(/\s+/g, " ");
    const ok = norm(actual) === norm(payload.expectedOutput);
    return {
      outcome: ok ? "correct" : "wrong",
      score: ok ? 1 : 0,
      summary: ok
        ? `输出 ${payload.expectedOutput} 正确`
        : `你的输出：${actual.trim() || "(空)"}，预期：${payload.expectedOutput}`,
    };
  }

  // Table variant
  const map = response && typeof response === "object" && !Array.isArray(response) ? response : {};
  const details: GradeDetail[] = [];
  for (let r = 0; r < payload.rows.length; r++) {
    for (let c = 0; c < payload.rows[r].length; c++) {
      const cell = payload.rows[r][c];
      if (!cell.blankId || !cell.expected) continue;
      const actual = (map[cell.blankId] || "").trim();
      details.push({
        label: `${payload.headers[c] || `列${c + 1}`}(行${r + 1})`,
        ok: matchTextAnswer(actual, cell.expected),
        expected: cell.expected,
        actual,
      });
    }
  }
  const hit = details.filter((d) => d.ok).length;
  const outcome =
    hit === details.length ? "correct" : hit >= Math.ceil(details.length / 2) ? "partial" : "wrong";
  return {
    outcome,
    score: details.length ? hit / details.length : 0,
    summary: `填对 ${hit} / ${details.length} 格`,
    details,
  };
}
