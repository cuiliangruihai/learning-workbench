import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { practiceApi } from "../api";
import { RichText } from "../components/RichText";
import { gradeChoice, gradeFill, gradeJudge, matchTextAnswer } from "../grading";
import { formatDueTime, formatDuration, formatRelativeTime } from "../labels";
import { renderMarkdown, resolvePracticeAssetUrl } from "../markdown";

describe("practice grading & labels & markdown & api", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("grades text matching, choice, judge, and all four fill variants", () => {
    expect(matchTextAnswer("", "答案")).toBe(false);
    expect(matchTextAnswer("`const`", "const 或 let")).toBe(true);
    expect(matchTextAnswer("随机", "随机（按偏移）")).toBe(true);
    expect(matchTextAnswer("按偏移", "随机（按偏移）")).toBe(true);
    expect(matchTextAnswer("其它", "随机")).toBe(false);

    expect(
      gradeChoice(
        {
          options: [
            { key: "A", text: "一" },
            { key: "B", text: "二" },
          ],
          multiSelect: false,
          correctKeys: ["B"],
        },
        ["b"],
      ).outcome,
    ).toBe("correct");

    expect(
      gradeChoice(
        {
          options: [
            { key: "A", text: "一" },
            { key: "B", text: "二" },
          ],
          multiSelect: true,
          correctKeys: ["A", "B"],
        },
        ["A"],
      ).outcome,
    ).toBe("wrong");

    expect(gradeJudge({ correctValue: "对" }, "对").outcome).toBe("correct");
    expect(gradeJudge({ correctValue: "对" }, "错").outcome).toBe("wrong");

    expect(
      gradeFill({ variant: "inline", expectedBlanks: ["FIFO", "LIFO"] }, ["fifo", "错误"]).outcome,
    ).toBe("partial");
    expect(gradeFill({ variant: "inline", expectedBlanks: ["A", "B"] }, ["a", "b"]).outcome).toBe(
      "correct",
    );
    expect(gradeFill({ variant: "inline", expectedBlanks: ["A"] }, ["wrong"]).outcome).toBe(
      "wrong",
    );

    const codeFill = {
      variant: "code" as const,
      intro: "填空",
      language: "ts",
      codeTemplate: "return [1] + [2];",
      slots: [
        { index: 1, label: "[1]", expected: "`a;`" },
        { index: 2, label: "[2]", expected: "b()" },
      ],
    };
    expect(gradeFill(codeFill, { "1": "a", "2": "b" }).outcome).toBe("correct");
    expect(gradeFill(codeFill, { "1": "a", "2": "x" }).outcome).toBe("partial");

    expect(
      gradeFill(
        { variant: "output", intro: "输出", language: "c", code: "printf", expectedOutput: "42" },
        " `42` ",
      ).outcome,
    ).toBe("correct");
    expect(
      gradeFill(
        { variant: "output", intro: "输出", language: "c", code: "printf", expectedOutput: "42" },
        "0",
      ).outcome,
    ).toBe("wrong");

    const tableFill = {
      variant: "table" as const,
      headers: ["操作", "复杂度"],
      rows: [
        [{ text: "查询" }, { blankId: "c1", expected: "O(1)" }],
        [{ text: "插入" }, { blankId: "c2", expected: "O(n)" }],
      ],
    };
    expect(gradeFill(tableFill, { c1: "O(1)", c2: "O(n)" }).outcome).toBe("correct");
    expect(gradeFill(tableFill, { c1: "O(1)", c2: "错" }).outcome).toBe("partial");
    expect(gradeFill(tableFill, { c1: "错", c2: "错" }).outcome).toBe("wrong");
  });

  it("formats durations, relative times, and due intervals", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-15T12:00:00.000Z"));
    const now = Date.now();

    expect(formatDuration(9000)).toBe("9 秒");
    expect(formatDuration(120000)).toBe("2 分钟");
    expect(formatDuration(125000)).toBe("2 分 5 秒");

    expect(formatRelativeTime(undefined)).toBe("尚未练习");
    expect(formatRelativeTime(new Date(now - 10_000).toISOString())).toBe("刚刚");
    expect(formatRelativeTime(new Date(now - 59_000).toISOString())).toBe("刚刚");
    expect(formatRelativeTime(new Date(now - 60_000).toISOString())).toBe("1 分钟前");
    expect(formatRelativeTime(new Date(now - 5 * 60_000).toISOString())).toBe("5 分钟前");
    expect(formatRelativeTime(new Date(now - 3 * 3600_000).toISOString())).toBe("3 小时前");
    expect(formatRelativeTime(new Date(now - 2 * 86_400_000).toISOString())).toBe("2 天前");
    expect(formatRelativeTime(new Date(now - 40 * 86_400_000).toISOString())).not.toContain("前");

    expect(formatDueTime(undefined)).toBe("待开始");
    expect(formatDueTime(new Date(now - 1000).toISOString())).toBe("已到期");
    expect(formatDueTime(new Date(now).toISOString())).toBe("已到期");
    expect(formatDueTime(new Date(now + 15 * 60_000).toISOString())).toBe("15 分钟后");
    expect(formatDueTime(new Date(now + 5 * 3600_000).toISOString())).toBe("5 小时后");
    expect(formatDueTime(new Date(now + 3 * 86_400_000).toISOString())).toBe("3 天后");
  });

  it("renders markdown with KaTeX, embeds, callouts, wikilinks, and strips scripts", () => {
    expect(renderMarkdown("")).toBe("");
    expect(resolvePracticeAssetUrl("/vault-assets/a.png")).toMatch(/\/vault-assets\/a\.png$/);
    expect(resolvePracticeAssetUrl("dir/图.png")).toMatch(/\/vault-assets\/dir\/%E5%9B%BE\.png$/);

    const md = [
      "行内公式 $x^2$ 与代码 `a+b`。",
      "",
      "$$\\int_0^1 x\\,dx$$",
      "",
      "```ts\nconst n = 1;\n```",
      "",
      "![[sound.mp3]] ![[pic.png|示例]] ![[doc.pdf]] ![图](assets/fig.svg) ![曲线|right|45%](assets/curve.svg) ![[diag.svg|45%]]",
      "",
      "参见 [[knowledge/格林公式.md#定义|格林公式]]。",
      "",
      "> [!tip] 思路提示\n> 先看边界闭合。",
      "",
      "<script>alert(1)</script>",
    ].join("\n");

    const html = renderMarkdown(md);
    expect(html).toContain("pw-math-inline");
    expect(html).toContain("pw-math-block");
    expect(html).toContain("pw-code-block");
    expect(html).toContain("<audio");
    expect(html).toContain("pw-embed-img");
    expect(html).toContain("pw-embed-chip");
    expect(html).toContain('data-wiki-link="格林公式.md"');
    expect(html).toContain("pw-callout is-tip");
    expect(html).toContain("is-float-right");
    expect(html).toContain("width: 45%");
    expect(html).not.toContain("<script>");

    const onWiki = vi.fn();
    render(<RichText text="参考 [[格林公式]] 内容" onWikiClick={onWiki} />);
    fireEvent.click(screen.getByRole("button", { name: "格林公式" }));
    expect(onWiki).toHaveBeenCalledWith("格林公式");
  });

  it("auto-packages summary, example, pitfall, and signal sections and clean list callouts", () => {
    const md = [
      "### 讲解",
      "",
      "先交代来源。",
      "",
      "### 基础例题：算一遍",
      "",
      "取 $A$、$B$ 相乘。",
      "",
      "### 成立前提与反例",
      "",
      "非方阵无行列式。",
      "",
      "### 解题信号",
      "",
      "零元素多就沿该行展开。",
      "",
      "### 总结",
      "",
      "- **尺寸**：左列等于右行。",
      "- **交换**：不总成立。",
      "",
      "### 练习与回查",
      "",
      "完成诊断题。",
      "",
      "> [!summary] 本章小结",
      ">",
      "> - 第一条",
      "> - 第二条",
    ].join("\n");

    const html = renderMarkdown(md);
    expect(html).toContain('data-section="example"');
    expect(html).toContain('class="pw-callout is-example"');
    expect(html).toContain('data-section="pitfall"');
    expect(html).toContain('class="pw-callout is-pitfall"');
    expect(html).toContain('data-section="signal"');
    expect(html).toContain('class="pw-callout is-signal"');
    expect(html).toContain('data-section="summary"');
    expect(html).toContain('class="pw-callout is-summary"');
    expect(html).toContain('<div class="pw-callout-title">总结</div>');
    expect(html).toContain('<div class="pw-callout-title">本章小结</div>');
    expect(html).not.toContain("<p></p><ul>");

    const nextHeadingIdx = html.indexOf("<h3>练习与回查</h3>");
    const summaryIdx = html.indexOf('data-section="summary"');
    expect(summaryIdx).toBeGreaterThan(-1);
    expect(nextHeadingIdx).toBeGreaterThan(summaryIdx);
    const afterSummary = html.slice(nextHeadingIdx);
    expect(afterSummary).not.toContain("</section>");

    const titleWithEntity = renderMarkdown("### 落点：A & B\n\n要点。");
    expect(titleWithEntity).toContain('data-section="summary"');
    expect(titleWithEntity).toContain("A &amp; B");
    expect(titleWithEntity).not.toContain("&amp;amp;");

    const listOnly = renderMarkdown("### 代表例题与回查\n\n- 例 1");
    expect(listOnly).not.toContain("is-example");

    const shortMath = renderMarkdown("不能推 $B=C$，但 $(A+B)^2=A^2+2AB+B^2$ 可换行。");
    expect(shortMath).toContain("pw-math-inline is-short");
    expect(shortMath).toMatch(/pw-math-inline"[^>]*><span class="katex">/);
  });

  it("handles all practiceApi endpoints and non-OK errors", async () => {
    const vault = practiceApi.vault;
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      Response.json({ ok: true }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await vault.bootstrap(true);
    expect(String(fetchMock.mock.calls[0][0])).toContain(
      "/api/practice/bootstrap?refresh=1&source=vault",
    );

    await practiceApi.resetMock();
    await vault.recordAttempt({ questionId: "q1", mode: "drill", outcome: "correct" });
    await vault.updateAttemptMeta({ questionId: "q1", attemptId: "a1", note: "note" });
    await vault.saveDraft({ questionId: "q1", draftText: "d" });
    await vault.getInkDraft("q1");
    await vault.saveInkDraft("q1", null);
    await vault.getInkSnapshot("snap1");
    await vault.toggleFsrs("q1", true);
    await vault.toggleStar("q1", true);
    await vault.resolveMistake("q1", true);
    await vault.recordSession({
      mode: "drill",
      label: "t",
      total: 1,
      correct: 1,
      partial: 0,
      wrong: 0,
      durationMs: 100,
    });
    await vault.updateSettings({ ratingMode: "four" });
    for (const [url] of fetchMock.mock.calls.slice(2)) {
      expect(new URL(String(url), location.href).searchParams.get("source")).toBe("vault");
    }
    await practiceApi.createQuestion({
      subject: "s",
      deck: "d",
      kind: "judge",
      stem: "st",
      correctAnswer: "对",
    });
    await practiceApi.getKnowledge("格林公式");
    expect(fetchMock).toHaveBeenCalledTimes(15);

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: "坏请求" }), { status: 400 })),
    );
    await expect(vault.bootstrap()).rejects.toThrow("坏请求");
  });
});
