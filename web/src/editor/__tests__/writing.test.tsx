import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import { undo } from "@codemirror/commands";
import { expect, it, vi } from "vitest";
import { buildNoteRecord } from "@/contracts/noteRecord";
import { EditorialEditor } from "../EditorialEditor";
import { applyFormat } from "../formatting";
import { computeScrollSpyState } from "../ArticleRail";
import { splitFrontmatter, updateFrontmatter } from "../frontmatter";

function setup(content: string, showRail = true) {
  const path = "knowledge/稿件.md";
  const meta = buildNoteRecord(path, content, 0);
  const onChange = vi.fn();
  const { container } = render(
    <EditorialEditor
      document={{ path, content, meta, size: meta.size, mtimeMs: 0 }}
      onChange={onChange}
      mode="live"
      showRail={showRail}
    />,
  );
  const view = EditorView.findFromDOM(container.querySelector(".cm-editor")!)!;
  const select = (anchor: number, head = anchor) =>
    act(() => view.dispatch({ selection: { anchor, head } }));
  const text = () => view.state.doc.toString();
  const selected = () =>
    view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to);
  return { view, select, text, selected, onChange };
}

function click(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}

it("反向选区可以反复切换粗体、斜体和高亮，撤销不影响相邻原文", () => {
  const { view, select, text, selected } = setup("前甲乙后");
  select(3, 1);
  click("加粗");
  expect(text()).toBe("前**甲乙**后");
  expect(selected()).toBe("甲乙");
  expect(view.state.selection.main.anchor).toBeGreaterThan(view.state.selection.main.head);
  click("斜体");
  expect(text()).toBe("前***甲乙***后");
  click("斜体");
  click("加粗");
  expect(text()).toBe("前甲乙后");
  click("高亮");
  expect(text()).toBe("前==甲乙==后");
  act(() => {
    undo(view);
  });
  expect(text()).toBe("前甲乙后");
  select(1);
  click("行内代码");
  expect(text()).toBe("前``甲乙后");
  expect(view.state.selection.main.head).toBe(2);
});

it("行命令保留缩进和空行，选区恰好结束在下一行开头时不改下一行", () => {
  const { view, select, text } = setup("甲\n  乙\n\n丙");
  select(0, view.state.doc.line(4).from);
  click("任务列表");
  expect(text()).toBe("- [ ] 甲\n  - [ ] 乙\n\n丙");
  click("任务列表");
  expect(text()).toBe("甲\n  乙\n\n丙");
  act(() => {
    applyFormat(view, "ordered");
  });
  expect(text()).toBe("1. 甲\n  2. 乙\n\n丙");
});

it("链接选中网址位置，公式和代码块包住选区并隔开前后文字", () => {
  const { view, select, text, selected } = setup("前正文后");
  select(1, 3);
  click("链接");
  expect(text()).toBe("前[正文](https://)后");
  expect(selected()).toBe("https://");
  act(() => {
    undo(view);
  });
  select(1, 3);
  click("格式与插入");
  click("公式块");
  expect(text()).toBe("前\n$$\n正文\n$$\n后");
  expect(selected()).toBe("正文");
  act(() => {
    undo(view);
  });
  select(1, 3);
  act(() => {
    applyFormat(view, "code");
  });
  expect(text()).toBe("前\n```\n正文\n```\n后");
});

it("查找支持字面量、循环、大小写和中文输入法，全部替换在一次撤销中恢复", () => {
  const original = "a.+ A.+ a.+\n中文";
  const { view, select, text, selected } = setup(original);
  select(0, 3);
  fireEvent.keyDown(view.contentDOM, { key: "f", ctrlKey: true });
  const input = screen.getByRole("textbox", { name: "查找内容" });
  expect(input).toHaveValue("a.+");
  expect(input).toHaveFocus();
  expect(screen.getByText("1 / 3")).toBeVisible();
  fireEvent.keyDown(input, { key: "Enter", isComposing: true });
  expect(screen.getByText("1 / 3")).toBeVisible();
  fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
  expect(screen.getByText("3 / 3")).toBeVisible();
  click("下一处匹配");
  click("下一处匹配");
  expect(selected()).toBe("A.+");
  click("区分大小写");
  expect(screen.getByText("2 / 2")).toBeVisible();
  click("展开替换");
  const replacement = screen.getByRole("textbox", { name: "替换为" });
  fireEvent.change(replacement, { target: { value: "$1" } });
  click("全部替换");
  expect(text()).toBe("$1 A.+ $1\n中文");
  expect(screen.getByText("0 / 0")).toBeVisible();
  fireEvent.keyDown(input, { key: "Escape" });
  expect(screen.queryByRole("search")).toBeNull();
  expect(view.contentDOM).toHaveFocus();
  act(() => {
    undo(view);
  });
  expect(text()).toBe(original);
});

it("查找打开时直接编辑正文会刷新命中位置，替换一处不会误改当前光标", () => {
  const { view, text, select } = setup("甲乙甲");
  click("查找和替换");
  fireEvent.change(screen.getByLabelText("查找内容"), { target: { value: "甲" } });
  act(() => view.dispatch({ changes: { from: 0, insert: "甲" } }));
  select(2);
  click("展开替换");
  click("替换");
  expect(text()).toBe("甲甲乙甲");
  click("替换");
  expect(text()).toBe("甲甲乙");
  expect(screen.getByText("1 / 2")).toBeVisible();
});

it("任务框只更新标记，移动行后仍对应正确任务，代码块内保留原文", () => {
  const { view, text } = setup("正文\n  - [ ] 第一题\n* [X] 第二题\n```\n- [ ] 示例\n```");
  expect(screen.getAllByRole("checkbox")).toHaveLength(2);
  act(() => view.dispatch({ changes: { from: 1, insert: "新增" } }));
  fireEvent.click(screen.getByRole("checkbox", { name: "第一题" }));
  expect(text()).toBe("正新增文\n  - [x] 第一题\n* [X] 第二题\n```\n- [ ] 示例\n```");
  fireEvent.click(screen.getByRole("checkbox", { name: "第二题" }));
  expect(text()).toContain("* [ ] 第二题");
});

it("目录检索能跳到折叠的同名子标题，抽屉选中后收起目录", () => {
  const { view } = setup(
    Array.from({ length: 6 }, (_, i) => `# 第${i}章\n## 回顾`).join("\n"),
    false,
  );
  expect(screen.queryByRole("navigation")).toBeNull();
  click("目录和属性");
  const input = screen.getByLabelText("筛选标题");
  fireEvent.change(input, { target: { value: "回顾" } });
  const choices = within(screen.getByRole("navigation")).getAllByRole("button", { name: "回顾" });
  expect(choices).toHaveLength(6);
  fireEvent.click(choices[4]);
  expect(view.state.selection.main.head).toBe(view.state.doc.line(10).from);
  expect(screen.queryByRole("navigation")).toBeNull();
});

it("长文滚动仅测量少数标题，进度四舍五入为 100 时不会提前跳到末章", () => {
  const at = vi.fn((index: number) => ({ index, top: index * 20 - 199400 }));
  const result = computeScrollSpyState({
    scrollTop: 199400,
    scrollHeight: 200500,
    clientHeight: 500,
    headingOffsets: { length: 10000, at },
  });
  expect(result).toEqual({ progress: 100, activeIndex: 9980 });
  expect(at.mock.calls.length).toBeLessThanOrEqual(16);
});

it("属性编辑只更新对应字段，保留 CRLF、注释、内联数组、嵌套结构及多行文本", () => {
  const raw = [
    "---",
    "# 原注释",
    "title: 'A # B'",
    "tags: [数学, '复习']",
    "meta:",
    "  year: 2026",
    "description: |",
    "  内容",
    "human_reviewed: false  # 审核",
    "...",
    "正文",
    "",
  ].join("\r\n");
  const fm = splitFrontmatter(raw);
  expect(fm.properties.title).toBe("A # B");
  expect(fm.reservedKeys).toEqual(["meta", "description"]);
  expect(updateFrontmatter(raw, { ...fm.properties, human_reviewed: true })).toBe(
    raw.replace("false", "true"),
  );
  expect(updateFrontmatter(raw, fm.properties)).toBe(raw);
});

it("在属性面板改标记后正文选区和新输入的属性仍保留", () => {
  const { view, select, text, selected } = setup("---\nhuman_reviewed: false\n---\n正文");
  act(() => view.dispatch({ changes: { from: 4, insert: "source: 书\n" } }));
  select(view.state.doc.length - 2, view.state.doc.length);
  fireEvent.click(screen.getByRole("checkbox", { name: "human_reviewed" }));
  expect(text()).toBe("---\nsource: 书\nhuman_reviewed: true\n---\n正文");
  expect(selected()).toBe("正文");
});
