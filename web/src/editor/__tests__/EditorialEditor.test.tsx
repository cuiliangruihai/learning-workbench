import { Profiler, StrictMode } from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { HeadingEntry, NoteDocument } from "@/contracts/types";
import { EditorView } from "@codemirror/view";
import { ArticleRail, buildTocTree, computeScrollSpyState } from "../ArticleRail";
import { EditorialEditor } from "../EditorialEditor";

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

function makeSampleNote(overrides: Partial<NoteDocument> = {}): NoteDocument {
  const content =
    overrides.content ??
    [
      "---",
      "tags:",
      "  - 机器学习",
      "human_reviewed: true",
      "cssclasses:",
      "  - eda-center-summary",
      "---",
      "## 数据的分类",
      "",
      "| --- || --- | --- |",
      "| 数值型 | 连续型 | 身高、体重 |",
      "| ^ | 离散型 | 家庭人数 |",
      "",
      "### 激活函数",
      "",
      "![曲线图|right|45%](assets/relu.svg)参考 [[神经网络训练技巧#权重初始化|权重初始化]] %% 重要提示 %%。",
      "",
      "> [!example|dashed]- 手算 Softmax",
      "> $$p_i = \\frac{e^{z_i}}{\\sum_j e^{z_j}}$$",
      "",
      "```python",
      "def relu(x):",
      "    return max(0, x)",
      "```",
    ].join("\n");

  return {
    path: overrides.path ?? "knowledge/数据探索与预处理.md",
    content,
    mtimeMs: 1700000000000,
    size: content.length,
    meta: {
      path: overrides.path ?? "knowledge/数据探索与预处理.md",
      title: "数据探索与预处理",
      folder: "knowledge",
      ext: "md",
      size: content.length,
      ctimeMs: 1700000000000,
      mtimeMs: 1700000000000,
      tags: ["机器学习"],
      humanReviewed: true,
      aliases: [],
      cssclasses: ["eda-center-summary"],
      properties: {
        tags: ["机器学习"],
        human_reviewed: true,
        cssclasses: ["eda-center-summary"],
      },
      headings: [
        { level: 2, text: "数据的分类", line: 8, slug: "数据的分类" },
        { level: 3, text: "激活函数", line: 14, slug: "激活函数" },
      ],
      links: [],
      backlinksCount: 0,
      wordCount: 120,
      isDraft: false,
      draftMissing: [],
      snippet: "",
      ...(overrides.meta ?? {}),
    },
  };
}

describe("ArticleRail & 40% scroll-spy", () => {
  it("builds a collapsible nested TOC tree and computes 40% viewport scroll-spy accurately", () => {
    const headings: HeadingEntry[] = [
      { level: 2, text: "第一章", line: 1, slug: "第一章" },
      { level: 3, text: "第一节", line: 5, slug: "第一节" },
      { level: 3, text: "第二节", line: 10, slug: "第二节" },
      { level: 2, text: "第二章", line: 20, slug: "第二章" },
    ];

    const tree = buildTocTree(headings);
    expect(tree).toHaveLength(2);
    expect(tree[0].children).toHaveLength(2);
    expect(tree[0].children[0].depth).toBe(1);
    expect(tree[0].children[0].ancestorKeys).toEqual([tree[0].key]);

    // 40% of 500px clientHeight = 200px threshold
    const spyMid = computeScrollSpyState({
      scrollTop: 500,
      scrollHeight: 1500,
      clientHeight: 500,
      headingOffsets: [
        { index: 0, top: -300 },
        { index: 1, top: 150 }, // <= 200 -> active!
        { index: 2, top: 260 }, // > 200
        { index: 3, top: 600 },
      ],
    });
    expect(spyMid.progress).toBe(50);
    expect(spyMid.activeIndex).toBe(1);

    // At very top -> index 0, 0%
    const spyTop = computeScrollSpyState({
      scrollTop: 0,
      scrollHeight: 1500,
      clientHeight: 500,
      headingOffsets: [
        { index: 0, top: 32 },
        { index: 1, top: 300 },
      ],
    });
    expect(spyTop).toEqual({ progress: 0, activeIndex: 0 });

    // At bottom -> last index, 100%
    const spyBottom = computeScrollSpyState({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
      headingOffsets: [
        { index: 0, top: -900 },
        { index: 1, top: 300 },
      ],
    });
    expect(spyBottom).toEqual({ progress: 100, activeIndex: 1 });
  });

  it("handles title scroll-top, rename pencil/dblclick, collapsible TOC, progress bar, and rail slots", () => {
    const onScrollTop = vi.fn();
    const onSelectHeading = vi.fn();
    const onRename = vi.fn();
    const headings: HeadingEntry[] = [
      { level: 2, text: "总览", line: 2, slug: "总览" },
      { level: 3, text: "细节", line: 8, slug: "细节" },
    ];

    render(
      <ArticleRail
        title="积分理解"
        notePath="knowledge/积分理解.md"
        headings={headings}
        activeHeadingIndex={1}
        progress={64}
        onScrollTop={onScrollTop}
        onSelectHeading={onSelectHeading}
        onRename={onRename}
        honeycombSlot={<div data-testid="slot-honeycomb">Honeycomb</div>}
        localMapSlot={<div data-testid="slot-local-map">LocalMap</div>}
        metadataSlot={<div data-testid="slot-metadata">Metadata</div>}
      />,
    );

    // Title & progress bar
    const titleBtn = screen.getByRole("button", { name: "积分理解" });
    expect(screen.getByRole("progressbar", { name: "阅读进度" })).toHaveAttribute("value", "64");
    expect(screen.getByText("64%")).toBeInTheDocument();

    // Slots rendered cleanly
    expect(screen.getByTestId("slot-honeycomb")).toBeInTheDocument();
    expect(screen.getByTestId("slot-local-map")).toBeInTheDocument();
    expect(screen.getByTestId("slot-metadata")).toBeInTheDocument();

    // Double-click title triggers rename without scroll jump
    fireEvent.doubleClick(titleBtn);
    expect(onRename).toHaveBeenCalledTimes(1);

    // Pencil button triggers rename
    fireEvent.click(screen.getByRole("button", { name: "重命名笔记" }));
    expect(onRename).toHaveBeenCalledTimes(2);

    // Nested TOC auto-expands parent of activeHeadingIndex (1 -> "细节")
    const toggleBtn = screen.getByRole("button", { name: "折叠「总览」" });
    expect(toggleBtn).toHaveAttribute("aria-expanded", "true");

    // Manual collapse works
    fireEvent.click(toggleBtn);
    expect(screen.getByRole("button", { name: "展开「总览」" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );

    expect(screen.queryByRole("button", { name: "细节" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "展开「总览」" }));
    // Clicking heading calls onSelectHeading
    fireEvent.click(screen.getByRole("button", { name: "细节" }));
    expect(onSelectHeading).toHaveBeenCalledWith(headings[1], 1);
  });
});

describe("EditorialEditor integration", () => {
  it("resolves repeated media once without replacing the reading body when the URL arrives", async () => {
    const doc = makeSampleNote({ content: "## 标题\n\n![图](plot.png)\n\n![[plot.png]]" });
    const resolveAssetUrl = vi.fn(async () => "blob:plot");
    render(
      <StrictMode>
        <EditorialEditor document={doc} mode="reading" resolveAssetUrl={resolveAssetUrl} />
      </StrictMode>,
    );
    const reading = screen.getByTestId("reading-view");
    const heading = reading.querySelector("h2");
    const images = reading.querySelectorAll("img");
    expect(images).toHaveLength(2);
    expect(images[0]).not.toHaveAttribute("src");
    await waitFor(() => expect(images[0]).toHaveAttribute("src", "blob:plot"));
    expect(resolveAssetUrl).toHaveBeenCalledTimes(1);
    expect(resolveAssetUrl).toHaveBeenCalledWith("plot.png", doc.path);
    expect(reading.querySelector("h2")).toBe(heading);
    for (const img of images) expect(img).toHaveAttribute("src", "blob:plot");
  });

  it("preserves video fragments, falls back on failure and ignores late URLs after switching notes", async () => {
    const content = "![[demo.mp4]]\n\n![[clip.mp3]]";
    let finish!: (url: string) => void;
    const slow = new Promise<string>((resolve) => {
      finish = resolve;
    });
    const resolveAssetUrl = (asset: string, path?: string) => {
      if (asset === "clip.mp3") return Promise.reject(new Error("Missing file"));
      if (path === "first.md") return slow;
      return path === "second.md" ? "blob:demo" : "blob:demo#t=5";
    };
    const editor = (path: string) => (
      <EditorialEditor
        document={makeSampleNote({ path, content })}
        mode="reading"
        resolveAssetUrl={resolveAssetUrl}
      />
    );
    const { container, rerender } = render(editor("first.md"));
    await waitFor(() =>
      expect(container.querySelector("audio")).toHaveAttribute("src", "clip.mp3"),
    );
    rerender(editor("second.md"));
    await waitFor(() =>
      expect(container.querySelector("video")).toHaveAttribute("src", "blob:demo#t=0.1"),
    );
    rerender(editor("third.md"));
    await act(async () => finish("blob:stale"));
    expect(container.querySelector("video")).toHaveAttribute("src", "blob:demo#t=5");
  });

  it("renders Reading View with structural tables, wrap images, collapsible callouts, wikilinks, cssclasses, and async assets", async () => {
    const onOpenLink = vi.fn();
    const resolveAssetUrl = vi.fn(async (rel: string) => `asset://vault/${rel}`);
    const doc = makeSampleNote();

    render(
      <EditorialEditor
        document={doc}
        mode="reading"
        onOpenLink={onOpenLink}
        resolveAssetUrl={resolveAssetUrl}
        honeycombSlot={<div data-testid="docked-honeycomb" />}
        localMapSlot={<div data-testid="docked-map" />}
      />,
    );

    const root = screen.getByTestId("editorial-editor");
    expect(root.classList.contains("eda-center-summary")).toBe(true);
    expect(screen.getByTestId("docked-honeycomb")).toBeInTheDocument();
    expect(screen.getByTestId("docked-map")).toBeInTheDocument();

    // Structural table rendered with row_header & rowspan=2
    const readingView = screen.getByTestId("reading-view");
    expect(readingView.querySelector('th[data-structural-role="row_header"]')).not.toBeNull();
    expect(readingView.querySelector('th[rowspan="2"]')).not.toBeNull();

    // Wrap-around image & async resolved URL
    await waitFor(() => {
      const img = readingView.querySelector<HTMLImageElement>(
        'img[data-asset-src="assets/relu.svg"]',
      );
      expect(img).not.toBeNull();
      expect(img!.getAttribute("src")).toBe("asset://vault/assets/relu.svg");
    });

    // Inline superscript comment rendered
    expect(readingView.querySelector(".mw-inline-comment-sup")?.textContent).toBe("重要提示");

    // WikiLink click triggers onOpenLink
    const wikilink = readingView.querySelector<HTMLElement>("a.mw-wikilink");
    expect(wikilink).not.toBeNull();
    fireEvent.click(wikilink!);
    expect(onOpenLink).toHaveBeenCalledWith(
      "神经网络训练技巧",
      "权重初始化",
      expect.any(MouseEvent),
    );

    // Collapsible dashed callout starts collapsed and expands on title click
    const callout = readingView.querySelector<HTMLElement>(
      '.callout[data-callout-metadata="dashed"]',
    );
    expect(callout).not.toBeNull();
    expect(callout!.classList.contains("is-collapsed")).toBe(true);
    fireEvent.click(callout!.querySelector(".callout-title")!);
    expect(callout!.classList.contains("is-collapsed")).toBe(false);
  });

  it("keeps typing 100% inside CM6 (ZERO React re-renders per keystroke), debounces save, and toggles Reading View on Cmd+E", () => {
    vi.useFakeTimers();
    try {
      const doc = makeSampleNote({
        content: "---\ntags:\n  - 机器学习\nhuman_reviewed: true\n---\n## 标题\n初始正文",
      });
      const onChange = vi.fn();
      const onSave = vi.fn();
      const onRender = vi.fn();

      const { container } = render(
        <Profiler id="editor" onRender={onRender}>
          <EditorialEditor
            document={doc}
            mode="live"
            onChange={onChange}
            onSave={onSave}
            saveDebounceMs={300}
          />
        </Profiler>,
      );

      // Flush initial mount/scroll-spy render stabilization
      act(() => {
        vi.advanceTimersByTime(50);
      });
      const rendersAfterMount = onRender.mock.calls.length;

      // Obtain real CM6 EditorView via EditorView.findFromDOM
      const cmEditorEl = container.querySelector<HTMLElement>(".cm-editor")!;
      const view = EditorView.findFromDOM(cmEditorEl)!;
      expect(view).not.toBeNull();

      // Simulate typing 10 sequential keystrokes in the body paragraph
      act(() => {
        for (const ch of "追加文字测试1234") {
          const end = view.state.doc.length;
          view.dispatch({ changes: { from: end, insert: ch } });
        }
      });

      // ZERO React re-renders occurred during typing!
      expect(onRender.mock.calls.length).toBe(rendersAfterMount);
      expect(onChange).toHaveBeenCalledTimes(10);
      expect(onSave).not.toHaveBeenCalled();

      // Debounced save fires once after 300ms
      act(() => {
        vi.advanceTimersByTime(310);
      });
      expect(onSave).toHaveBeenCalledTimes(1);
      expect(onSave).toHaveBeenCalledWith(
        expect.stringContaining("初始正文追加文字测试1234"),
        doc.path,
      );

      // Cmd+E switches to Reading View and immediately reflects the typed text!
      fireEvent.keyDown(screen.getByTestId("editorial-editor"), { key: "e", metaKey: true });
      expect(screen.getByTestId("editorial-editor")).toHaveAttribute("data-editor-mode", "reading");
      expect(screen.getByTestId("reading-view").textContent).toContain("初始正文追加文字测试1234");
    } finally {
      vi.useRealTimers();
    }
  });

  it("provides knowledge/ root property suggestions in the docked FrontmatterPanel", () => {
    const doc = makeSampleNote({
      path: "knowledge/积分理解.md",
      content: "---\ntags:\n  - 微积分\nhuman_reviewed: true\n---\n正文",
    });
    const onChange = vi.fn();

    render(
      <EditorialEditor
        document={doc}
        mode="reading"
        onChange={onChange}
        allProperties={["tags", "human_reviewed", "aliases", "cssclasses", "source_url", "author"]}
      />,
    );

    // Click "+ 添加属性" -> blank query in knowledge/ root suggests ONLY unused core keys
    fireEvent.click(screen.getByRole("button", { name: "+ 添加属性" }));
    const listbox = screen.getByRole("listbox", { name: "属性建议" });
    const blankOptions = [...listbox.querySelectorAll("button")].map((b) => b.textContent);
    expect(blankOptions).toEqual(["aliases", "cssclasses"]);

    // Typing searches allProperties
    const input = screen.getByRole("textbox", { name: "新属性名" });
    fireEvent.change(input, { target: { value: "source" } });
    const typedOptions = [
      ...screen.getByRole("listbox", { name: "属性建议" }).querySelectorAll("button"),
    ].map((b) => b.textContent);
    expect(typedOptions).toEqual(["source_url"]);

    // Clicking suggestion adds property and updates markdown frontmatter
    fireEvent.mouseDown(screen.getByRole("button", { name: "source_url" }));
    expect(onChange).toHaveBeenCalledWith(expect.stringContaining("source_url:"), doc.path);
  });

  it("flushes debounced save immediately on Cmd+S and copies codeblock text on button click", () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const doc = makeSampleNote();
    const onSave = vi.fn();

    render(<EditorialEditor document={doc} mode="reading" onSave={onSave} saveDebounceMs={5000} />);

    // Copy code button copies clean source code text
    const copyBtn = screen.getByRole("button", { name: "复制代码" });
    fireEvent.click(copyBtn);
    expect(writeText).toHaveBeenCalledWith("def relu(x):\n    return max(0, x)");

    // Mutate property then immediately press Cmd+S -> flushes save without waiting 5s
    fireEvent.click(screen.getByRole("checkbox", { name: "human_reviewed" }));
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByTestId("editorial-editor"), { key: "s", metaKey: true });
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith(expect.stringContaining("human_reviewed: false"), doc.path);
  });
});

it("简洁模式只显示文档已有的目录和属性，保留按需查找，停用格式操作", async () => {
  const editor = (content: string) => (
    <EditorialEditor minimal document={makeSampleNote({ content })} mode="live" />
  );
  const { container, rerender } = render(editor("随记"));
  expect(screen.queryByTestId("article-rail")).toBeNull();
  expect(container.querySelector(".ce-tools-row, .ce-tools, .ce-find")).toBeNull();
  const view = EditorView.findFromDOM(container.querySelector(".cm-editor")!)!;
  act(() => view.dispatch({ selection: { anchor: 0, head: 2 } }));
  fireEvent.keyDown(view.contentDOM, { ctrlKey: true, key: "b" });
  fireEvent.keyDown(view.contentDOM, { ctrlKey: true, key: "i" });
  fireEvent.keyDown(view.contentDOM, { altKey: true, shiftKey: true, key: "L", code: "KeyL" });
  expect(view.state.doc.toString()).toBe("随记");
  fireEvent.keyDown(view.contentDOM, { metaKey: true, key: "f" });
  expect(screen.getByLabelText("查找内容")).toHaveValue("随记");
  fireEvent.keyDown(screen.getByLabelText("查找内容"), { key: "Escape" });
  expect(screen.queryByRole("search")).toBeNull();

  const sections = Array.from({ length: 9 }, (_, i) => "## 第" + i + "节").join("\n");
  act(() => view.dispatch({ changes: { from: 0, to: 2, insert: sections } }));
  expect(await screen.findByRole("navigation")).toBeVisible();
  expect(screen.queryByTestId("frontmatter-panel")).toBeNull();
  expect(screen.queryByLabelText("筛选标题")).toBeNull();
  expect(screen.queryByRole("progressbar")).toBeNull();
  rerender(editor("---\ntags: [笔记]\n---\n正文"));
  expect(screen.queryByRole("navigation")).toBeNull();
  expect(screen.getByTestId("frontmatter-panel")).toHaveTextContent("笔记");
  expect(screen.queryByText("+ 添加属性")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "笔记属性" }));
  expect(view.state.selection.main.head).toBe(0);
  expect(view.contentDOM).toHaveTextContent("tags:");
  rerender(editor("正文"));
  expect(screen.queryByTestId("article-rail")).toBeNull();
});
