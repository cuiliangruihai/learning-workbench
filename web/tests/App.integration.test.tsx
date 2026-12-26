import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { App } from "@/App";
import { MemoryBackendAdapter } from "@/contracts/ipc";
import type { Project, ProjectId } from "@/home/projects";

function mockProjects({
  status = "available",
  live = true,
  failed,
}: {
  status?: Project["availability"]["status"];
  live?: boolean;
  failed?: ProjectId;
} = {}) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => {
      const id = path.split("/").pop();
      if (failed && failed === id) throw new Error("offline");
      return Response.json({
        id,
        url: "http://localhost:6789/",
        availability: {
          status: id === "english" ? status : "unconfigured",
          message: "请检查项目地址。",
        },
        today:
          id === "english"
            ? {
                message: "请检查英语 API。",
                data: live
                  ? {
                      pending: 225,
                      completed: 5,
                      total: 230,
                      percent: 2,
                      reviewCount: 230,
                      newCount: 0,
                      overdue: 1997,
                      nextAction: "继续今日练习",
                      skills: [{ key: "reading", label: "阅读", count: 169 }],
                    }
                  : null,
              }
            : null,
      });
    }),
  );
}
beforeEach(() => mockProjects());

const SAMPLE_NOTE_A = `---
tags:
  - 微积分
  - 曲线积分
human_reviewed: true
---

![曲线固定时，从单位权重到子弧选择，再到连续加权|right|45%](assets/曲线长度与位置权重.svg)设 $L$ 是一条分段光滑的平面曲线。

$$
\\int_L f\\,ds = \\lim_{\\max_i \\Delta s_i \\to 0} \\sum_i f(p_i)\\,\\Delta s_i
$$

%% 待学习
> [!example]- 例子
> 这里引用了 [[空间直线在平面上的正交投影|正交投影]]。
%%
`;

const SAMPLE_NOTE_B = `---
tags:
  - 线性代数
human_reviewed: false
---

# 空间直线在平面上的正交投影

与 [[积分理解|积分的统一视角]] 相关的基础几何内容。
`;

describe("学习工作台", () => {
  it("opens notes, switches modes (live/reading/source), and preserves raw content byte-for-byte", async () => {
    const backend = new MemoryBackendAdapter({
      "knowledge/积分理解.md": SAMPLE_NOTE_A,
      "knowledge/空间直线在平面上的正交投影.md": SAMPLE_NOTE_B,
    });

    render(<App backend={backend} initialNotePath="knowledge/积分理解.md" />);

    await waitFor(() => {
      expect(screen.getByTestId("editorial-editor")).toBeInTheDocument();
    });

    // Switch to source mode and verify exact byte-for-byte preservation (YAML, wrap image, %%comment%%, callout, math)
    fireEvent.click(screen.getByRole("button", { name: "源码" }));
    const textarea = (await screen.findByTestId("source-editor")) as HTMLTextAreaElement;
    expect(textarea.value).toBe(SAMPLE_NOTE_A);

    // Save via Cmd+S without edits -> byte-for-byte identical
    fireEvent.keyDown(window, { key: "s", metaKey: true });
    await waitFor(async () => {
      const saved = await backend.readNote("knowledge/积分理解.md");
      expect(saved.content).toBe(SAMPLE_NOTE_A);
    });

    // Switch to reading mode
    fireEvent.click(screen.getByRole("button", { name: "阅读" }));
    await waitFor(() => {
      expect(screen.getByTestId("reading-view")).toBeInTheDocument();
    });
  });

  it("supports search, tag/YAML filtering, and backlinks panel", async () => {
    const backend = new MemoryBackendAdapter({
      "knowledge/积分理解.md": SAMPLE_NOTE_A,
      "knowledge/空间直线在平面上的正交投影.md": SAMPLE_NOTE_B,
    });

    render(<App backend={backend} initialNotePath="knowledge/积分理解.md" />);

    await waitFor(() => {
      expect(screen.getByText(/反链（1）/)).toBeInTheDocument();
    });
    expect(screen.getByText("空间直线在平面上的正交投影")).toBeInTheDocument();

    // Filter by tag
    fireEvent.click(screen.getByRole("button", { name: "筛选" }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /#微积分/ })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("button", { name: /#线性代数/ }));
    expect(screen.getByText(/匹配笔记（1）/)).toBeInTheDocument();

    // Full-text search
    fireEvent.click(screen.getByRole("button", { name: "搜索" }));
    const searchInput = screen.getByPlaceholderText("全文搜索标题、正文、标签…");
    fireEvent.change(searchInput, { target: { value: "正交投影" } });
    await waitFor(() => {
      expect(screen.getAllByText("空间直线在平面上的正交投影").length).toBeGreaterThanOrEqual(1);
    });
  });

  it("silently hot-reloads clean notes and guards dirty notes on external edits", async () => {
    const backend = new MemoryBackendAdapter({
      "knowledge/积分理解.md": SAMPLE_NOTE_A,
    });

    render(<App backend={backend} initialNotePath="knowledge/积分理解.md" />);
    await waitFor(() => {
      expect(screen.getByTestId("editorial-editor")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "源码" }));
    const textarea = (await screen.findByTestId("source-editor")) as HTMLTextAreaElement;

    // 1. Clean buffer -> silent hot-reload
    const updatedExternal = SAMPLE_NOTE_A + "\n外部新增一行\n";
    backend.simulateExternalWrite("knowledge/积分理解.md", updatedExternal);
    await waitFor(() => {
      expect(textarea.value).toBe(updatedExternal);
    });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    // 2. Dirty buffer -> conflict banner instead of silently overwriting
    fireEvent.change(textarea, { target: { value: updatedExternal + "本地未保存修改" } });
    backend.simulateExternalWrite("knowledge/积分理解.md", "外部冲突内容");
    await waitFor(() => {
      expect(screen.getByRole("alert")).toBeInTheDocument();
    });
    expect(textarea.value).toContain("本地未保存修改");

    // User chooses to load disk version
    fireEvent.click(screen.getByRole("button", { name: "加载磁盘版本" }));
    await waitFor(() => {
      expect(textarea.value).toBe("外部冲突内容");
    });
  });

  it("creates a new note inside knowledge/ with tag tmp on Cmd+N and avoids filename collisions", async () => {
    const backend = new MemoryBackendAdapter({
      "knowledge/积分理解.md": SAMPLE_NOTE_A,
    });

    render(<App backend={backend} />);

    // Wait for initial vault metadata to load (injected backend opens editor view directly)
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "新建笔记" })).toBeInTheDocument();
    });

    const isMac = /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent);
    const shortcutInit = isMac ? { key: "n", metaKey: true } : { key: "n", ctrlKey: true };

    // First Cmd+N -> knowledge/未命名.md
    fireEvent.keyDown(window, shortcutInit);
    await waitFor(async () => {
      const doc = await backend.readNote("knowledge/未命名.md");
      expect(doc.content).toContain("tags:\n  - tmp");
      expect(doc.meta.folder).toBe("knowledge");
      expect(doc.meta.tags).toContain("tmp");
    });

    // Second Cmd+N -> knowledge/未命名 1.md (no collision)
    fireEvent.keyDown(window, shortcutInit);
    await waitFor(async () => {
      const doc2 = await backend.readNote("knowledge/未命名 1.md");
      expect(doc2.content).toContain("tags:\n  - tmp");
      expect(doc2.meta.tags).toContain("tmp");
    });

    // Both tabs opened
    expect(await screen.findByRole("tab", { name: /未命名$/ })).toBeInTheDocument();
    expect(await screen.findByRole("tab", { name: /未命名 1$/ })).toBeInTheDocument();
  });

  it("opens knowledge cards review view and card preview pane", async () => {
    const backend = new MemoryBackendAdapter({
      "check/微积分卡.md":
        "#flashcards/微积分\n\n为什么积分区域要一分为二？::因为上边界分段切换。\n",
    });

    render(<App backend={backend} initialNotePath="check/微积分卡.md" />);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "卡片" })).toBeInTheDocument();
    });

    // Right sidebar Card Preview tab
    fireEvent.click(screen.getByRole("button", { name: "卡片预览" }));
    await waitFor(() => {
      expect(screen.getAllByText(/为什么积分区域要一分为二/).length).toBeGreaterThanOrEqual(2);
      expect(document.querySelector(".mw-card-preview-deck-pill")).toHaveTextContent(
        "#flashcards/微积分",
      );
    });

    // Top bar full Flashcard Review view (hides MD sidebars and tabs cleanly)
    fireEvent.click(screen.getByRole("button", { name: "卡片" }));
    await waitFor(() => {
      const names = [...document.querySelectorAll(".mw-deck-item-name")].map(
        (el) => el.textContent,
      );
      expect(names).toContain("微积分");
    });
    expect(document.querySelector(".mw-card-preview-deck-pill")).toBeNull();
  });

  it("首页同时展示卡组和英语任务，可以添加并勾选手动待办", async () => {
    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId("home-view")).toBeInTheDocument();
    });
    expect(screen.getByText("今日待办")).toBeInTheDocument();
    expect(screen.getByText(/15 张待刷/)).toBeInTheDocument();
    expect(screen.getByText("微积分")).toBeInTheDocument();
    expect(screen.getByTestId("english-todo-section")).toBeInTheDocument();
    expect(await screen.findByText("今日英语待刷")).toBeInTheDocument();
    expect(screen.getByText("阅读")).toBeInTheDocument();

    // Add a manual todo via input + submit
    const input = screen.getByLabelText("添加今日待办");
    fireEvent.change(input, { target: { value: "背完 20 个阅读高频词" } });
    fireEvent.submit(input.closest("form")!);
    expect(screen.getByText("背完 20 个阅读高频词")).toBeInTheDocument();

    // Toggle manual todo checked
    const todoCheckbox = screen.getByRole("checkbox", {
      name: "切换待办「背完 20 个阅读高频词」状态",
    });
    expect(todoCheckbox).toHaveAttribute("aria-checked", "false");
    fireEvent.click(todoCheckbox);
    expect(todoCheckbox).toHaveAttribute("aria-checked", "true");
  });

  it("勾选卡组更新待刷数，从首页进入复习后可以返回", async () => {
    render(<App />);
    await screen.findByText("225 项待练");
    const calcCheck = screen.getByRole("checkbox", { name: "标记卡组「微积分」已完成" });
    fireEvent.click(calcCheck);
    expect(screen.getByText(/10 张待刷/)).toBeInTheDocument();

    // Launch live FlashcardReviewView from Home
    fireEvent.click(screen.getByTestId("home-start-review"));
    await waitFor(() => {
      const names = [...document.querySelectorAll(".mw-deck-item-name")].map(
        (el) => el.textContent,
      );
      expect(names).toContain("微积分");
    });

    fireEvent.click(screen.getByRole("button", { name: "首页" }));
    expect(await screen.findByTestId("home-view")).toBeInTheDocument();
  });

  it("从首页进入英语练习，可展开笔记抽屉并切换全屏", async () => {
    render(<App />);
    await screen.findByText("225 项待练");
    fireEvent.click(screen.getByTestId("home-start-english"));
    await waitFor(() => {
      expect(screen.getByTestId("english-view")).toBeInTheDocument();
    });

    // Click bottom-left MD icon -> opens non-disruptive Right Slide-Over Drawer right beside English view
    fireEvent.click(screen.getByTestId("open-md-editor-icon"));
    await waitFor(() => {
      expect(screen.getByTestId("note-drawer")).toBeInTheDocument();
      expect(screen.getByTestId("english-view")).toBeInTheDocument();
      expect(screen.getByTestId("editorial-editor")).toBeInTheDocument();
    });

    // Stage 2: Expand drawer to Fullscreen MD Editor
    fireEvent.click(screen.getByTestId("expand-editor-fullscreen"));
    await waitFor(() => {
      expect(screen.queryByTestId("note-drawer")).not.toBeInTheDocument();
      expect(screen.getByTestId("editorial-editor")).toBeInTheDocument();
      expect(screen.getByTestId("collapse-editor-to-drawer")).toBeInTheDocument();
    });

    // Collapse back to drawer over Home, then press Escape to dismiss cleanly
    fireEvent.click(screen.getByTestId("collapse-editor-to-drawer"));
    await waitFor(() => {
      expect(screen.getByTestId("home-view")).toBeInTheDocument();
      expect(screen.getByTestId("note-drawer")).toBeInTheDocument();
    });
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByTestId("note-drawer")).not.toBeInTheDocument();
    });
  });

  it("replaces demo cards with the selected folder without changing the English service", async () => {
    vi.stubGlobal("showDirectoryPicker", async () => ({
      name: "empty-notes",
      async *entries() {
        yield* [];
      },
    }));
    render(<App />);
    expect(await screen.findByText("微积分")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "打开笔记目录" }));
    expect(await screen.findByText("切换目录")).toBeInTheDocument();
    expect(screen.queryByText("微积分")).not.toBeInTheDocument();
    expect(screen.getByText("225 项待练")).toBeInTheDocument();
  });

  it("数学项目检查失败时提示重试，刷新恢复后清除提示", async () => {
    mockProjects({ failed: "math" });
    render(<App />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/数学.*重试/);
    expect(screen.getByText("225 项待练")).toBeInTheDocument();
    mockProjects();
    fireEvent.click(screen.getByRole("button", { name: "刷新项目状态" }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  it("keeps a live summary but disables the wrong project", async () => {
    mockProjects({ status: "mismatch" });
    render(<App />);
    expect(await screen.findByText("225 项待练")).toBeInTheDocument();
    expect(screen.getByTestId("home-start-english")).toBeDisabled();
    expect(screen.getByText("地址不匹配").closest("a")).not.toHaveAttribute("href");
    fireEvent.click(screen.getByRole("button", { name: "英语" }));
    expect(screen.queryByTitle("词汇内化 · 英语学习工作台")).not.toBeInTheDocument();
  });
  it("opens a configured English site without inventing offline progress", async () => {
    mockProjects({ live: false });
    render(<App />);
    expect(await screen.findByText("请检查英语 API。")).toBeInTheDocument();
    expect(screen.queryByText("今日英语待刷")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("home-start-english"));
    expect(screen.getByTitle("词汇内化 · 英语学习工作台")).toHaveAttribute(
      "src",
      "http://localhost:6789/",
    );
  });

  it("navigates to Learning Overview with mastery diagnosis, 7-day forecast, and direct mistake jumps", async () => {
    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId("home-view")).toBeInTheDocument();
    });

    // Switch to Insights tab via left activity rail
    fireEvent.click(screen.getByTestId("nav-insights"));
    await waitFor(() => {
      expect(screen.getByTestId("insights-view")).toBeInTheDocument();
    });

    expect(screen.getByRole("heading", { name: "学习概览" })).toBeInTheDocument();
    expect(screen.getByTestId("insights-cards-mastery")).toBeInTheDocument();
    expect(screen.getByTestId("insights-english-radar")).toBeInTheDocument();
    expect(screen.getByTestId("insights-forecast")).toBeInTheDocument();
    expect(screen.getByTestId("insights-mistake-causes")).toBeInTheDocument();
    expect(screen.getByTestId("insights-mistakes-row")).toBeInTheDocument();

    // Verify zero past-time vanity metrics (no heatmap, no streaks, no duration, no retention jargon)
    expect(screen.queryByText(/保持率/)).not.toBeInTheDocument();
    expect(screen.queryByText(/学习时长/)).not.toBeInTheDocument();
    expect(screen.queryByText(/热力图/)).not.toBeInTheDocument();
    expect(screen.queryByText(/连续 \d+ 天/)).not.toBeInTheDocument();

    // Switch Future 7-day Forecast from 知识卡 -> 英语
    const forecastEnglishTab = screen
      .getByTestId("insights-forecast")
      .querySelector('[role="tab"]:nth-child(2)') as HTMLElement;
    fireEvent.click(forecastEnglishTab);
    expect(forecastEnglishTab).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText(/本周共到期/)).toBeInTheDocument();

    // Switch Mistake Causes from 英语错因 -> 卡片学科
    const cardCauseTab = screen.getByRole("tab", { name: "卡片学科" });
    fireEvent.click(cardCauseTab);
    expect(cardCauseTab).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText(/累计知识卡遗忘/)).toBeInTheDocument();

    // Click a frequent mistake English word -> jumps to English view
    fireEvent.click(screen.getByRole("button", { name: /ubiquitous/ }));
    await waitFor(() => {
      expect(screen.getByTestId("english-view")).toBeInTheDocument();
    });

    // Return to Overview and click a forgotten card -> jumps to FlashcardReviewView
    fireEvent.click(screen.getByTestId("nav-insights"));
    await waitFor(() => {
      expect(screen.getByTestId("insights-view")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("button", { name: /格林公式/ }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "卡片" })).toHaveAttribute("aria-current", "page");
      expect(screen.getByText(/二重积分什么时候必须把积分区域一分为二/)).toBeInTheDocument();
    });
  });
});
