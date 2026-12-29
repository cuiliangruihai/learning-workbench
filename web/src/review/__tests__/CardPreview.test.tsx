import { Compartment, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it, vi } from "vitest";
import {
  createCardLivePreviewExtension,
  findCardRanges,
  type CardLivePreviewOptions,
} from "../cm6CardLivePreview";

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
