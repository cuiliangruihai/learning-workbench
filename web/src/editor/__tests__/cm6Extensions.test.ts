import { beforeAll, describe, expect, it, vi } from "vitest";
import { Compartment, EditorState } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin } from "@codemirror/view";
import { createEditorialExtensions } from "../cm6Extensions";

beforeAll(() => {
  if (typeof Range !== "undefined" && !Range.prototype.getClientRects) {
    Range.prototype.getClientRects = () =>
      ({
        length: 0,
        item: () => null,
        [Symbol.iterator]: [][Symbol.iterator],
      }) as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () =>
      ({
        x: 0,
        y: 0,
        width: 0,
        height: 0,
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        toJSON: () => ({}),
      }) as DOMRect;
  }
});

function mountEditor(doc: string, options: Parameters<typeof createEditorialExtensions>[0] = {}) {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const state = EditorState.create({
    doc,
    extensions: createEditorialExtensions(options),
  });
  const view = new EditorView({ state, parent });
  return {
    view,
    parent,
    cleanup: () => {
      view.destroy();
      parent.remove();
    },
  };
}

describe("CodeMirror 6 Live Preview extensions", () => {
  it("renders inline and multi-line display KaTeX widgets when cursor is outside, and reveals raw LaTeX when cursor enters", () => {
    const doc = [
      "Intro paragraph",
      "Inline math $x^2 + y^2$ here.",
      "$$",
      "\\int_a^b f(x)\\,dx",
      "$$",
    ].join("\n");

    const { view, parent, cleanup } = mountEditor(doc);
    try {
      // Cursor starts at offset 0 (on "Intro paragraph"), so both math spans render as KaTeX widgets
      const widgets = parent.querySelectorAll(".mw-cm-math-widget");
      expect(widgets.length).toBe(2);
      expect(widgets[0].innerHTML).toContain("katex");
      expect(widgets[1].classList.contains("is-display")).toBe(true);
      expect(widgets[1].innerHTML).toContain("katex");

      // Move cursor inside the inline math `$x^2 + y^2$`
      const inlinePos = doc.indexOf("x^2");
      view.dispatch({ selection: { anchor: inlinePos } });

      const widgetsAfterMove = parent.querySelectorAll(".mw-cm-math-widget");
      // Only the display math remains collapsed as a widget; inline math reveals raw text
      expect(widgetsAfterMove.length).toBe(1);
      expect(parent.textContent).toContain("$x^2 + y^2$");
    } finally {
      cleanup();
    }
  });

  it("空公式块首次输入后移开光标即可预览", () => {
    const { view, parent, cleanup } = mountEditor("正文\n$$\n\n$$\n尾行");
    try {
      expect(parent.querySelector(".mw-cm-math-widget")).toBeNull();
      const from = view.state.doc.line(3).from;
      view.dispatch({ changes: { from, insert: "x+1" }, selection: { anchor: from + 3 } });
      view.dispatch({ selection: { anchor: 0 } });
      expect(parent.querySelector(".mw-cm-math-widget")).toHaveTextContent("x");
    } finally {
      cleanup();
    }
  });

  it("applies callout line decorations including dashed metadata opt-out", () => {
    const doc = [
      "> [!warning] 注意边界",
      "> 梯度可能消失",
      "",
      "> [!example|dashed] 手算例题",
      "> 内容",
    ].join("\n");

    const { parent, cleanup } = mountEditor(doc);
    try {
      const warningLines = parent.querySelectorAll(
        '.cm-line.mw-cm-callout-line[data-callout="warning"]',
      );
      expect(warningLines.length).toBe(2);
      expect(warningLines[0].classList.contains("mw-cm-callout-header")).toBe(true);
      expect(warningLines[1].classList.contains("mw-cm-callout-body")).toBe(true);

      const dashedLines = parent.querySelectorAll(
        '.cm-line.mw-cm-callout-line[data-callout="example"][data-callout-metadata="dashed"]',
      );
      expect(dashedLines.length).toBe(2);
    } finally {
      cleanup();
    }
  });

  it("decorates codeblock header bar and 6-color rainbow indents while skipping mermaid", () => {
    const doc = [
      "```python",
      "def solve():",
      "    if True:",
      "        return 42",
      "```",
      "",
      "```mermaid",
      "graph TD",
      "    A --> B",
      "```",
    ].join("\n");

    const { parent, cleanup } = mountEditor(doc);
    try {
      const langHeader = parent.querySelector(
        '.cm-line.mw-codeblock-has-lang[data-mw-code-lang="Python"]',
      );
      expect(langHeader).not.toBeNull();
      expect(parent.querySelectorAll(".mw-indent.mw-indent-1").length).toBeGreaterThanOrEqual(2);
      expect(parent.querySelectorAll(".mw-indent.mw-indent-2").length).toBeGreaterThanOrEqual(1);

      // Mermaid lines should NOT receive mw-codeblock-line decoration
      const mermaidLines = [...parent.querySelectorAll(".cm-line")].filter((el) =>
        el.textContent?.includes("A --> B"),
      );
      expect(mermaidLines).toHaveLength(1);
      expect(mermaidLines[0].querySelector(".mw-indent")).toBeNull();
    } finally {
      cleanup();
    }
  });

  it("decorates standalone block comments and inline superscript comments", () => {
    const doc = [
      "%% 独立注释 %%",
      "这是一句话 %% 行内角标 %% 继续正文",
      "行内代码 `%% 不触发 %%` 正常",
    ].join("\n");

    const { parent, cleanup } = mountEditor(doc);
    try {
      expect(parent.querySelectorAll(".cm-line.mw-block-comment-line")).toHaveLength(1);
      expect(parent.querySelectorAll(".cm-line.mw-inline-comment-line")).toHaveLength(1);
      expect(parent.querySelectorAll(".mw-cm-comment-delim").length).toBeGreaterThanOrEqual(4);
      expect(parent.querySelectorAll(".mw-cm-comment-text").length).toBeGreaterThanOrEqual(2);
    } finally {
      cleanup();
    }
  });

  it("styles WikiLinks and invokes onOpenLink on Cmd/Ctrl+mousedown", () => {
    const onOpenLink = vi.fn();
    const doc = "请看 [[激活函数#ReLU 函数|ReLU]] 笔记。";
    const { parent, cleanup } = mountEditor(doc, { onOpenLink });

    try {
      const linkEl = parent.querySelector<HTMLElement>(".mw-cm-wikilink");
      expect(linkEl).not.toBeNull();
      expect(linkEl!.getAttribute("data-wikilink-target")).toBe("激活函数");
      expect(linkEl!.getAttribute("data-wikilink-heading")).toBe("ReLU 函数");

      // Regular click does not navigate
      linkEl!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      expect(onOpenLink).not.toHaveBeenCalled();

      // Cmd+click navigates
      linkEl!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, metaKey: true }));
      expect(onOpenLink).toHaveBeenCalledTimes(1);
      expect(onOpenLink).toHaveBeenCalledWith("激活函数", "ReLU 函数", expect.any(MouseEvent));
    } finally {
      cleanup();
    }
  });

  it("cleanly plugs in and dynamically reconfigures external Extension[] via Compartment", () => {
    const compartment = new Compartment();
    const { view, parent, cleanup } = mountEditor("Hello world", {
      extraCompartment: compartment,
      extraExtensions: [],
    });

    try {
      expect(parent.querySelector(".custom-plugin-line")).toBeNull();

      const customPlugin = ViewPlugin.fromClass(
        class {
          decorations = Decoration.set([Decoration.line({ class: "custom-plugin-line" }).range(0)]);
        },
        { decorations: (v) => v.decorations },
      );

      view.dispatch({ effects: compartment.reconfigure([customPlugin]) });
      expect(parent.querySelector(".custom-plugin-line")).not.toBeNull();
    } finally {
      cleanup();
    }
  });

  it("updates shared math, table and emphasis previews when a code fence changes", () => {
    const doc = "Intro\n~~~\n**bold** $x$\n\n| A | B |\n| -- | -- |\n| 1 | 2 |\n~~~";
    const { view, parent, cleanup } = mountEditor(doc);
    const widgets = ".mw-cm-strong, .mw-cm-math-widget, .mw-cm-table-widget";
    try {
      expect(parent.querySelectorAll(widgets)).toHaveLength(0);
      const from = doc.indexOf("~~~");
      view.dispatch({ changes: { from, to: from + 3, insert: "" } });
      expect(parent.querySelectorAll(widgets)).toHaveLength(3);
      view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf("| A") } });
      expect(parent.querySelector(".mw-cm-table-widget")).toBeNull();
      view.dispatch({ selection: { anchor: 0 } });
      expect(parent.querySelectorAll(widgets)).toHaveLength(3);
      view.dispatch({ changes: { from, insert: "~~~" } });
      expect(parent.querySelectorAll(widgets)).toHaveLength(0);
    } finally {
      cleanup();
    }
  });

  it("renders Obsidian-style Live Preview for frontmatter, headings, bold, links, and tables when cursor is outside", () => {
    const doc = [
      "---",
      "tags:",
      "  - 微积分",
      "---",
      "Intro paragraph.",
      "",
      "## Section Title",
      "",
      "Here is **bold text** and [Example](https://example.com).",
      "",
      "| Col A | Col B |",
      "| --- | --- |",
      "| 1 | 2 |",
    ].join("\n");

    const { view, parent, cleanup } = mountEditor(doc);
    try {
      // Place cursor on "Intro paragraph." so frontmatter, heading, bold, link, and table are all collapsed
      const introPos = doc.indexOf("Intro paragraph.");
      view.dispatch({ selection: { anchor: introPos } });

      expect(parent.querySelector(".mw-cm-frontmatter-pill")).not.toBeNull();
      expect(parent.querySelector(".mw-cm-table-widget table")).not.toBeNull();
      expect(parent.querySelector(".mw-cm-strong")?.textContent).toBe("bold text");
      expect(parent.querySelector(".mw-cm-md-link")?.textContent).toBe("Example");
      const h2Line = [...parent.querySelectorAll(".cm-line")].find((el) =>
        el.textContent?.includes("Section Title"),
      );
      expect(h2Line?.textContent).toBe("Section Title");

      // Move cursor into the bold line -> reveals raw markdown markers
      const boldPos = doc.indexOf("bold text");
      view.dispatch({ selection: { anchor: boldPos } });
      expect(parent.textContent).toContain("**bold text**");

      // Moving cursor across unrelated prose preserves collapsed frontmatter and table widgets
      view.dispatch({ selection: { anchor: introPos } });
      const tableWidgetBefore = parent.querySelector(".mw-cm-table-widget");
      const fmPillBefore = parent.querySelector(".mw-cm-frontmatter-pill");
      view.dispatch({ selection: { anchor: introPos + 5 } });
      expect(parent.querySelector(".mw-cm-table-widget")).toBe(tableWidgetBefore);
      expect(parent.querySelector(".mw-cm-frontmatter-pill")).toBe(fmPillBefore);
    } finally {
      cleanup();
    }
  });

  it("clicks a reused horizontal rule widget safely after shrinking the document above it", () => {
    const prefix = "Long introductory paragraph that will be deleted before clicking the rule.\n\n";
    const doc = `${prefix}---\n\nTail`;
    const { view, parent, cleanup } = mountEditor(doc);
    try {
      const hr = parent.querySelector<HTMLElement>(".mw-cm-hr");
      expect(hr).not.toBeNull();

      // Shrink the document while keeping the cursor on `Tail` so `---` stays rendered as a widget.
      view.dispatch({
        changes: { from: 0, to: prefix.length, insert: "" },
        selection: { anchor: doc.length - prefix.length },
      });
      expect(view.state.doc.length).toBeLessThan(prefix.length);

      const reusedHr = parent.querySelector<HTMLElement>(".mw-cm-hr");
      expect(reusedHr).not.toBeNull();
      expect(() =>
        reusedHr!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true })),
      ).not.toThrow();
      expect(view.state.selection.main.anchor).toBeGreaterThanOrEqual(0);
      expect(view.state.selection.main.anchor).toBeLessThanOrEqual(view.state.doc.length);
    } finally {
      cleanup();
    }
  });
});

it("单行输入后公式、表格和提示框仍对应原文，跨行公式内部和结构变化会重新解析", () => {
  const { view, parent, cleanup } = mountEditor(
    "正文\n$$\nx+1\n$$\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n> [!tip] 提示",
  );
  try {
    view.dispatch({ changes: { from: 1, insert: "新的正文" } });
    expect(parent.querySelector(".mw-cm-math-widget")).toBeTruthy();
    expect(parent.querySelector(".mw-cm-table-widget")).toHaveTextContent("A");
    expect(parent.querySelector(".mw-cm-callout-header")).toBeTruthy();
    view.dispatch({ changes: { from: view.state.doc.line(3).from, insert: "y+" } });
    expect(parent.querySelector(".mw-cm-math-widget")).toHaveTextContent("y");
    view.dispatch({ selection: { anchor: view.state.doc.line(7).from } });
    expect(parent.querySelector(".mw-cm-table-widget")).toBeNull();
    view.dispatch({ changes: { from: 0, to: view.state.doc.line(1).to, insert: "```" } });
    expect(parent.querySelector(".mw-cm-math-widget")).toBeNull();
    expect(parent.querySelector(".mw-cm-callout-header")).toBeNull();
  } finally {
    cleanup();
  }
});
