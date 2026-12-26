import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryBackendAdapter, type WorkbenchBackend } from "@/contracts/ipc";
import type { Fsrs7ScheduleSnapshot, ParsedFlashcard } from "@/contracts/types";
import {
  createCardLivePreviewExtension,
  findCardRanges,
  type CardLivePreviewOptions,
} from "../cm6CardLivePreview";
import { CardPreviewPane, resolveCardIndexForCursor } from "../CardPreviewPane";

function makeCard(overrides: Partial<ParsedFlashcard> = {}): ParsedFlashcard {
  return {
    id: "check/demo.md::^sr-id-1::0",
    notePath: "check/demo.md",
    blockId: "^sr-id-1",
    cardIndexInQuestion: 0,
    deckPath: "#flashcards/数学",
    cardType: "single",
    context: "demo > 泰勒展开",
    front: "求 $\\lim_{x\\to 0}\\frac{\\sin x}{x}$",
    back: "结果为 $1$",
    startLine: 5,
    endLine: 5,
    separatorLine: 5,
    audioEmbeds: [],
    knowledgeLinks: [],
    schedule: null,
    status: "new",
    ...overrides,
  };
}

function makeSchedule(overrides: Partial<Fsrs7ScheduleSnapshot> = {}): Fsrs7ScheduleSnapshot {
  const dueAtMs = new Date(2026, 11, 28, 9, 30, 0).getTime();
  return {
    cardId: "check/demo.md::^sr-id-1::0",
    dueAtMs,
    dueIso: new Date(dueAtMs).toISOString(),
    scheduledDays: 4.78,
    stability: 3.9221,
    stabilityFast: 3.13768,
    difficulty: 3.5307,
    state: 2,
    reps: 4,
    lapses: 1,
    learningStep: 0,
    lastReviewAtMs: dueAtMs - 4 * 86_400_000,
    lastReviewIso: new Date(dueAtMs - 4 * 86_400_000).toISOString(),
    retrievability: 0.9,
    algorithm: "fsrs7",
    ...overrides,
  };
}

function mountLivePreviewEditor(doc: string, options: CardLivePreviewOptions = {}) {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const compartment = new Compartment();
  const state = EditorState.create({
    doc,
    extensions: [compartment.of(createCardLivePreviewExtension(options))],
  });
  const view = new EditorView({ state, parent });
  return {
    view,
    parent,
    compartment,
    cleanup: () => {
      view.destroy();
      parent.remove();
    },
  };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("findCardRanges", () => {
  it("detects single-line :: and ::: cards and multi-line ? and ?? cards with > blockquote explanations", () => {
    const md = [
      "---",
      "knowledge:",
      '  - "[[ArkUI]]"',
      "---",
      "#flashcards/移动终端开发/01-初识鸿蒙",
      "",
      "## 填空与双向",
      "",
      "存放应用资源文件的目录是 `________`。::`resources` ^sr-id-abc1",
      "apple:::苹果",
      "",
      "## 单选",
      "",
      "鸿蒙应用的声明式 UI 界面框架是（ ）。",
      "A. ArkTS",
      "B. ArkUI",
      "?",
      "B",
      "> 提纲 1.1 原文：ArkUI 是声明式 UI 框架。",
      "",
      "正向题面",
      "??",
      "反向答案",
      "> 补充说明引用行",
    ].join("\n");

    const ranges = findCardRanges(md);
    expect(ranges).toHaveLength(4);

    // 1. Single-line `::`
    expect(ranges[0]).toEqual({
      start: 8,
      end: 8,
      separator: 8,
      column: md.split("\n")[8].indexOf("::"),
      length: 2,
      isReversed: false,
    });

    // 2. Single-line reversed `:::`
    expect(ranges[1]).toEqual({
      start: 9,
      end: 9,
      separator: 9,
      column: 5,
      length: 3,
      isReversed: true,
    });

    // 3. Multi-line `?` preserving `>` blockquote explanation
    expect(ranges[2]).toEqual({
      start: 13,
      end: 18,
      separator: 16,
      column: 0,
      length: 1,
      isReversed: false,
    });

    // 4. Multi-line reversed `??` preserving `>` blockquote explanation
    expect(ranges[3]).toEqual({
      start: 20,
      end: 23,
      separator: 21,
      column: 0,
      length: 2,
      isReversed: true,
    });
  });

  it("detects #flashcards tags in YAML frontmatter (list and flow styles) and returns empty when untagged", () => {
    const untagged = "普通标题\n\nFoo::Bar\n";
    expect(findCardRanges(untagged)).toEqual([]);

    const commentedTag = "%% #flashcards %%\n\nFoo::Bar\n";
    expect(findCardRanges(commentedTag)).toEqual([]);

    const yamlList = ["---", "tags:", "  - flashcards/数学", "---", "导数::极限"].join("\n");
    expect(findCardRanges(yamlList)).toEqual([
      { start: 4, end: 4, separator: 4, column: 2, length: 2, isReversed: false },
    ]);

    const yamlFlow = ["---", 'tags: [other, "#flashcards"]', "---", "a:::b"].join("\n");
    expect(findCardRanges(yamlFlow)).toEqual([
      { start: 3, end: 3, separator: 3, column: 1, length: 3, isReversed: true },
    ]);
  });

  it("ignores separators inside inline code, inline math, wikilinks, escaped \\::, frontmatter, fenced blocks, $$ math, and comments", () => {
    const md = [
      "---",
      "title: meta::ignored",
      "tags: [flashcards/测试]",
      "---",
      "使用 `std::vector` 和 $f::g$ 以及 [[笔记::别名]] 还有 \\:: 与 \\::: 都不拆卡",
      "带保护区的真实卡片 `a::b` $x::y$ [[p::q]] \\:: :: 真实答案",
      "",
      "```ts",
      "const notCard = 'foo::bar';",
      "question",
      "?",
      "answer",
      "```",
      "",
      "~~~md",
      "tilde::ignored",
      "~~~",
      "",
      "$$",
      "x::y",
      "$$",
      "",
      "<!-- html::comment -->",
      "<!--",
      "multiline",
      "?",
      "html comment",
      "-->",
      "",
      "%% obsidian::comment %%",
      "%%",
      "multiline",
      "?",
      "obsidian comment",
      "%%",
      "",
      "有效卡片::有效答案",
    ].join("\n");

    const lines = md.split("\n");
    const ranges = findCardRanges(md);

    expect(ranges).toHaveLength(2);
    expect(ranges[0]).toEqual({
      start: 5,
      end: 5,
      separator: 5,
      column: lines[5].lastIndexOf("::"),
      length: 2,
      isReversed: false,
    });
    expect(ranges[1]).toEqual({
      start: 36,
      end: 36,
      separator: 36,
      column: 4,
      length: 2,
      isReversed: false,
    });
  });
});

describe("createCardLivePreviewExtension", () => {
  it("applies flashcard line classes, data-question labels, .is-editing marker toggle, cursor listener, and safe Compartment.reconfigure", () => {
    const doc = [
      "#flashcards/算法",
      "",
      "快排平均复杂度::O(n log n)",
      "",
      "什么是哈希冲突？",
      "?",
      "不同键映射到同一槽位。",
      "> 常见解决方式：链地址法与开放定址法。",
    ].join("\n");

    const onCursorLineChange = vi.fn();
    const { view, parent, compartment, cleanup } = mountLivePreviewEditor(doc, {
      enabled: true,
      onCursorLineChange,
    });

    try {
      // Single-line card (line 3) has .mw-flashcard, .mw-fc-single, .mw-fc-start, .mw-fc-end, data-question="题目 01"
      const cardStarts = parent.querySelectorAll<HTMLElement>(".cm-line.mw-fc-start");
      expect(cardStarts).toHaveLength(2);
      expect(cardStarts[0].getAttribute("data-question")).toBe("题目 01");
      expect(cardStarts[0].classList.contains("mw-flashcard")).toBe(true);
      expect(cardStarts[0].classList.contains("mw-fc-single")).toBe(true);
      expect(cardStarts[0].classList.contains("mw-fc-end")).toBe(true);

      // Multi-line card (lines 5..8) has data-question="题目 02" and preserves blockquote end line
      expect(cardStarts[1].getAttribute("data-question")).toBe("题目 02");
      expect(cardStarts[1].classList.contains("mw-fc-question")).toBe(true);
      expect(cardStarts[1].classList.contains("mw-fc-question-end")).toBe(true);

      const dividerLine = parent.querySelector<HTMLElement>(".cm-line.mw-fc-divider");
      expect(dividerLine?.textContent).toBe("?");

      const endLines = parent.querySelectorAll<HTMLElement>(".cm-line.mw-fc-end");
      expect(endLines).toHaveLength(2);
      expect(endLines[1].textContent).toContain("常见解决方式");

      // Marker `.mw-fc-marker` starts NOT editing while cursor is at offset 0 (line 1)
      const initialMarkers = parent.querySelectorAll<HTMLElement>(".mw-fc-marker");
      expect(initialMarkers).toHaveLength(2);
      expect(initialMarkers[0].textContent).toBe("::");
      expect(initialMarkers[0].classList.contains("is-editing")).toBe(false);

      // Move cursor onto `::` on line 3 -> toggles `.is-editing` and emits onCursorLineChange(3)
      const line3 = view.state.doc.line(3);
      const sepCol = line3.text.indexOf("::");
      view.dispatch({ selection: { anchor: line3.from + sepCol + 1 } });

      expect(onCursorLineChange).toHaveBeenCalledTimes(1);
      expect(onCursorLineChange).toHaveBeenLastCalledWith(3);

      const editingMarker = parent.querySelector<HTMLElement>(".mw-fc-marker.is-editing");
      expect(editingMarker?.textContent).toBe("::");

      // Move cursor within the SAME line away from `::` -> removes `.is-editing`, does NOT re-fire onCursorLineChange
      view.dispatch({ selection: { anchor: line3.from } });
      expect(parent.querySelectorAll(".mw-fc-marker.is-editing")).toHaveLength(0);
      expect(onCursorLineChange).toHaveBeenCalledTimes(1);

      // Move cursor to line 7 -> fires onCursorLineChange(7)
      const line7 = view.state.doc.line(7);
      view.dispatch({ selection: { anchor: line7.from } });
      expect(onCursorLineChange).toHaveBeenCalledTimes(2);
      expect(onCursorLineChange).toHaveBeenLastCalledWith(7);

      // Compartment.reconfigure toggles enabled off & on without throwing
      expect(() =>
        view.dispatch({
          effects: compartment.reconfigure(
            createCardLivePreviewExtension({ enabled: false, onCursorLineChange }),
          ),
        }),
      ).not.toThrow();
      expect(parent.querySelectorAll(".mw-flashcard")).toHaveLength(0);

      expect(() =>
        view.dispatch({
          effects: compartment.reconfigure(
            createCardLivePreviewExtension({ enabled: true, onCursorLineChange }),
          ),
        }),
      ).not.toThrow();
      expect(parent.querySelectorAll(".cm-line.mw-fc-start")).toHaveLength(2);
    } finally {
      cleanup();
    }
  });
});

describe("CardPreviewPane", () => {
  it("shows warm empty states when no note is open or note has zero flashcards", async () => {
    const backend = new MemoryBackendAdapter({
      "knowledge/普通笔记.md": "# 普通笔记\n\n没有闪卡标签。",
    });

    const { rerender } = render(
      <CardPreviewPane notePath={null} noteContent={null} cursorLine={null} backend={backend} />,
    );

    expect(screen.getByText("打开一篇含 #flashcards 标签的笔记以预览闪卡")).toBeInTheDocument();

    rerender(
      <CardPreviewPane
        notePath="knowledge/普通笔记.md"
        noteContent="# 普通笔记\n\n没有闪卡标签。"
        cursorLine={1}
        backend={backend}
      />,
    );

    expect(await screen.findByText("当前笔记暂无闪卡")).toBeInTheDocument();
  });

  it("loads cards, follows cursorLine across cards & reversed siblings, navigates, jumps to source, and renders FSRS-7 telemetry", async () => {
    const schedule = makeSchedule();
    const cards: ParsedFlashcard[] = [
      makeCard({
        id: "check/math.md::^sr-id-1::0",
        notePath: "check/math.md",
        cardIndexInQuestion: 0,
        deckPath: "#flashcards/数学/分析",
        cardType: "single-reversed",
        context: "math > 极限",
        front: "重要极限 $\\lim_{x\\to 0}\\frac{\\sin x}{x}$",
        back: "等于 $1$\n\n> [!tip] 提示\n> 用夹逼准则证明。",
        startLine: 4,
        endLine: 4,
        separatorLine: 4,
        schedule,
        status: "due",
      }),
      makeCard({
        id: "check/math.md::^sr-id-1::1",
        notePath: "check/math.md",
        cardIndexInQuestion: 1,
        deckPath: "#flashcards/数学/分析",
        cardType: "single-reversed",
        context: "math > 极限",
        front: "反面：哪个极限等于 $1$？",
        back: "$\\lim_{x\\to 0}\\frac{\\sin x}{x}$",
        startLine: 4,
        endLine: 4,
        separatorLine: 4,
        schedule: null,
        status: "new",
      }),
      makeCard({
        id: "check/math.md::^sr-id-2::0",
        notePath: "check/math.md",
        cardIndexInQuestion: 0,
        deckPath: "#flashcards/数学/分析",
        cardType: "multi",
        context: "math > 音标与代码",
        front: "长元音 `/i:/` 发音要点",
        back: [
          "嘴角向两侧拉平。",
          "",
          "| 项目 | 值 |",
          "| --- | --- |",
          "| 音标 | /i:/ |",
          "",
          "```ts",
          "const ok = true;",
          "```",
        ].join("\n"),
        startLine: 9,
        endLine: 13,
        separatorLine: 10,
        audioEmbeds: ["assets/phonetic/phonetic-1.mp3"],
        schedule: makeSchedule({
          cardId: "check/math.md::^sr-id-2::0",
          stability: 12.5,
          stabilityFast: 10.25,
          difficulty: 2.4,
          retrievability: 0.945,
          reps: 7,
        }),
        status: "scheduled",
      }),
    ];

    const playSpy = vi
      .spyOn(HTMLMediaElement.prototype, "play")
      .mockImplementation(async () => undefined);
    const pauseSpy = vi
      .spyOn(HTMLMediaElement.prototype, "pause")
      .mockImplementation(() => undefined);

    const baseBackend = new MemoryBackendAdapter();
    const parseNoteCards = vi.fn(async () => cards);
    const resolveAssetUrl = vi.fn(async (rel: string) => `asset://local/${rel}`);
    const backend: WorkbenchBackend = Object.assign(
      Object.create(Object.getPrototypeOf(baseBackend)),
      baseBackend,
      { parseNoteCards, resolveAssetUrl },
    );

    const onJumpToLine = vi.fn();
    const onOpenFullReview = vi.fn();

    const { rerender } = render(
      <CardPreviewPane
        notePath="check/math.md"
        noteContent="#flashcards/数学/分析\n..."
        cursorLine={4}
        backend={backend}
        onJumpToLine={onJumpToLine}
        onOpenFullReview={onOpenFullReview}
      />,
    );

    // Wait for initial load
    await waitFor(() => {
      expect(screen.getByTestId("card-preview-count")).toHaveTextContent("1 / 3");
    });

    // Toolbar displays note short title & deck pill
    expect(screen.getByText("math")).toBeInTheDocument();
    expect(screen.getByText("#flashcards/数学/分析")).toBeInTheDocument();
    expect(screen.getByText("math > 极限")).toBeInTheDocument();

    // KaTeX + Callout rendered in faces
    expect(screen.getByTestId("card-preview-front").querySelector(".katex")).not.toBeNull();
    expect(screen.getByTestId("card-preview-back").querySelector(".callout")).not.toBeNull();

    // FSRS-7 telemetry footer rendered with all required metrics
    const telemetry = screen.getByTestId("card-preview-telemetry");
    expect(telemetry).toHaveTextContent("状态");
    expect(telemetry).toHaveTextContent("待复习");
    expect(telemetry).toHaveTextContent("稳定性 S");
    expect(telemetry).toHaveTextContent("3.92 天");
    expect(telemetry).toHaveTextContent("快稳 S_fast");
    expect(telemetry).toHaveTextContent("3.14 天");
    expect(telemetry).toHaveTextContent("难度 D");
    expect(telemetry).toHaveTextContent("3.53");
    expect(telemetry).toHaveTextContent("记忆率 R");
    expect(telemetry).toHaveTextContent("90%");
    expect(telemetry).toHaveTextContent("下次复习时间");
    expect(telemetry).toHaveTextContent("2026-12-28 09:30");

    // Jump to source & open full review callbacks
    fireEvent.click(screen.getByRole("button", { name: "定位源码" }));
    expect(onJumpToLine).toHaveBeenCalledWith(4);

    fireEvent.click(screen.getByRole("button", { name: /复习此卡组/ }));
    expect(onOpenFullReview).toHaveBeenCalledWith("#flashcards/数学/分析");

    // Manual navigation: 上一张 disabled at 0, click 下一张 -> sibling card 2 (index 1, no schedule)
    const prevBtn = screen.getByRole("button", { name: "上一张" });
    const nextBtn = screen.getByRole("button", { name: "下一张" });
    expect(prevBtn).toBeDisabled();
    fireEvent.click(nextBtn);

    expect(screen.getByTestId("card-preview-count")).toHaveTextContent("2 / 3");
    expect(screen.queryByTestId("card-preview-telemetry")).not.toBeInTheDocument();
    expect(prevBtn).not.toBeDisabled();

    // Cursor moves to blank line 6 (nearest preceding is startLine 4) -> preserves sibling index 1!
    rerender(
      <CardPreviewPane
        notePath="check/math.md"
        noteContent="#flashcards/数学/分析\n..."
        cursorLine={6}
        backend={backend}
        onJumpToLine={onJumpToLine}
        onOpenFullReview={onOpenFullReview}
      />,
    );
    expect(screen.getByTestId("card-preview-count")).toHaveTextContent("2 / 3");

    // Cursor moves into card 3 [9, 13] -> switches to card 3
    rerender(
      <CardPreviewPane
        notePath="check/math.md"
        noteContent="#flashcards/数学/分析\n..."
        cursorLine={11}
        backend={backend}
        onJumpToLine={onJumpToLine}
        onOpenFullReview={onOpenFullReview}
      />,
    );

    expect(screen.getByTestId("card-preview-count")).toHaveTextContent("3 / 3");
    expect(nextBtn).toBeDisabled();
    expect(screen.getByTestId("card-preview-telemetry")).toHaveTextContent("已排程");
    expect(screen.getByTestId("card-preview-telemetry")).toHaveTextContent("94.5%");

    // Jump to source now emits card 3's exact startLine (9)
    fireEvent.click(screen.getByRole("button", { name: "定位源码" }));
    expect(onJumpToLine).toHaveBeenLastCalledWith(9);

    // Codeblock + Table rendered in card 3 answer
    const backEl = screen.getByTestId("card-preview-back");
    expect(backEl.querySelector("table")).not.toBeNull();
    expect(backEl.querySelector(".mw-codeblock")).not.toBeNull();

    // Audio embed play button is rendered, resolves asset URL, and invokes Audio.play/pause
    const audioBtn = screen.getByRole("button", { name: /播放音频 phonetic-1\.mp3/ });
    expect(audioBtn).toBeInTheDocument();
    fireEvent.click(audioBtn);
    await waitFor(() => {
      expect(resolveAssetUrl).toHaveBeenCalledWith(
        "assets/phonetic/phonetic-1.mp3",
        "check/math.md",
      );
      expect(playSpy).toHaveBeenCalledTimes(1);
    });

    // Click 上一张 returns to card 2 and stops playing audio
    fireEvent.click(prevBtn);
    expect(screen.getByTestId("card-preview-count")).toHaveTextContent("2 / 3");
    expect(pauseSpy).toHaveBeenCalled();
  });

  it("debounces noteContent edits and ignores stale async parseNoteCards responses", async () => {
    vi.useFakeTimers();

    let resolveFirst!: (cards: ParsedFlashcard[]) => void;
    let resolveSecond!: (cards: ParsedFlashcard[]) => void;
    let callCount = 0;

    const baseBackend = new MemoryBackendAdapter();
    const parseNoteCards = vi.fn(() => {
      callCount++;
      if (callCount === 1) {
        return new Promise<ParsedFlashcard[]>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return new Promise<ParsedFlashcard[]>((resolve) => {
        resolveSecond = resolve;
      });
    });

    const backend: WorkbenchBackend = Object.assign(
      Object.create(Object.getPrototypeOf(baseBackend)),
      baseBackend,
      { parseNoteCards },
    );

    const { rerender } = render(
      <CardPreviewPane
        notePath="check/live.md"
        noteContent="#flashcards\n旧题目::旧答案"
        cursorLine={2}
        backend={backend}
      />,
    );

    // Immediate parse on initial notePath mount
    expect(parseNoteCards).toHaveBeenCalledTimes(1);

    // Edit noteContent -> debounced (~100ms)
    rerender(
      <CardPreviewPane
        notePath="check/live.md"
        noteContent="#flashcards\n新题目::新答案"
        cursorLine={2}
        backend={backend}
      />,
    );
    expect(parseNoteCards).toHaveBeenCalledTimes(1);

    await act(async () => {
      vi.advanceTimersByTime(110);
    });
    expect(parseNoteCards).toHaveBeenCalledTimes(2);

    // Resolve SECOND (fresh) response first, then resolve FIRST (stale) response later
    await act(async () => {
      resolveSecond([
        makeCard({ id: "fresh", notePath: "check/live.md", front: "新题目", back: "新答案" }),
      ]);
      await Promise.resolve();
    });
    expect(screen.getByTestId("card-preview-front")).toHaveTextContent("新题目");

    await act(async () => {
      resolveFirst([
        makeCard({ id: "stale", notePath: "check/live.md", front: "旧题目", back: "旧答案" }),
      ]);
      await Promise.resolve();
    });

    // Fresh content must NOT be overwritten by the stale response
    expect(screen.getByTestId("card-preview-front")).toHaveTextContent("新题目");
  });

  it("resolveCardIndexForCursor handles cursor above first card, covering spans, and sibling preservation", () => {
    const cards = [
      makeCard({ id: "c0", startLine: 5, endLine: 5, cardIndexInQuestion: 0 }),
      makeCard({ id: "c1", startLine: 5, endLine: 5, cardIndexInQuestion: 1 }),
      makeCard({ id: "c2", startLine: 10, endLine: 14, cardIndexInQuestion: 0 }),
    ];

    expect(resolveCardIndexForCursor(cards, 1, 0, false)).toBe(0);
    expect(resolveCardIndexForCursor(cards, 1, 1, true)).toBe(1);
    expect(resolveCardIndexForCursor(cards, 5, 1, true)).toBe(1);
    expect(resolveCardIndexForCursor(cards, 12, 1, true)).toBe(2);
    expect(resolveCardIndexForCursor(cards, 20, 0, true)).toBe(2);
  });
});
