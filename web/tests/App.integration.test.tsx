import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { App } from "@/App";
import { loadPanel } from "@/loadPanel";
import { MemoryBackendAdapter } from "@/contracts/ipc";
import type { Project, ProjectId } from "@/home/projects";

function makeMockPracticePayload(source: "mock" | "vault" = "mock") {
  return {
    source,
    questions: [
      {
        id: "q_calc_demo",
        sourcePath: "check/微积分.md",
        sourceTitle: "微积分",
        subject: "微积分",
        deck: "二重积分",
        kind: "qa",
        payload: { compact: true },
        stem: "二重积分何时把积分区域一分为二？",
        correctAnswer: "上边界分段切换时",
        hints: [],
        knowledgeLinks: ["格林公式"],
        defaultInFsrs: true,
        lineNo: 5,
      },
    ],
    subjects: [
      {
        subject: "微积分",
        total: 10,
        attempted: 4,
        mistakes: 1,
        dueFsrs: 5,
        newFsrs: 2,
        decks: [
          {
            subject: "微积分",
            deck: "二重积分",
            sourcePath: "check/微积分.md",
            sourceTitle: "微积分",
            total: 10,
            byKind: { qa: 10 },
            attempted: 4,
            mistakes: 1,
            dueFsrs: 5,
            newFsrs: 2,
          },
        ],
      },
      {
        subject: "考研 408",
        total: 12,
        attempted: 3,
        mistakes: 2,
        dueFsrs: 10,
        newFsrs: 1,
        decks: [],
      },
    ],
    state: {
      version: 1,
      updatedAt: "2026-04-01T00:00:00.000Z",
      progress: {},
      settings: {
        autoEnqueueMistakes: true,
        ratingMode: "two",
        showSourceBadge: true,
      },
      sessions: [],
    },
    server: {
      vaultDir: "/vault",
      host: "127.0.0.1",
      port: 5188,
      lanUrls: [],
      statePath: "/vault/.myworld/practice-state.json",
    },
  };
}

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
    vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path.includes("/api/practice/bootstrap")) {
        const source = path.includes("source=vault") ? "vault" : "mock";
        const payload = makeMockPracticePayload(source);
        if (path.includes("summary=1")) {
          return Response.json({
            source,
            subjects: payload.subjects.map(({ decks, ...counts }) => ({
              ...counts,
              deckCount: decks.length,
            })),
          });
        }
        return Response.json(payload);
      }
      if (path.includes("/api/practice/mock/reset")) {
        return Response.json(makeMockPracticePayload("mock"));
      }
      if (path.includes("/api/practice/ink/draft") || path.includes("/api/practice/ink/snapshot")) {
        return Response.json({ document: null });
      }
      if (path.includes("/api/practice/roadmaps")) {
        const source = path.includes("source=vault") ? "vault" : "mock";
        return Response.json({ source, roadmaps: [] });
      }
      if (path.includes("/api/practice/")) {
        return Response.json({ ok: true, progress: { attempts: [] }, subjects: [] });
      }
      if (path.includes("/api/english/today")) {
        if (!live) {
          return Response.json({ error: "请检查英语 API。" }, { status: 503 });
        }
        return Response.json({
          review_count: 225,
          weak_skill: "speaking",
          skill_counts: { reading: 179, listening: 28, spelling: 9, speaking: 9 },
          tasks: [],
        });
      }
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
beforeEach(() => {
  window.localStorage.clear();
  mockProjects();
});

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

async function expectLiveEditor() {
  // The mode switch appears once the note is open and the lazy editor has started loading.
  // Let Vitest finish the cold CodeMirror import outside the DOM query's timeout.
  await screen.findByRole("group", { name: /编辑模式$/ });
  await act(vi.dynamicImportSettled);
  expect(await screen.findByTestId("editorial-editor")).toBeInTheDocument();
}

describe("学习工作台", () => {
  it("opens notes, switches modes (live/reading/source), and preserves raw content byte-for-byte", async () => {
    const backend = new MemoryBackendAdapter({
      "knowledge/积分理解.md": SAMPLE_NOTE_A,
      "knowledge/空间直线在平面上的正交投影.md": SAMPLE_NOTE_B,
    });

    render(<App backend={backend} initialNotePath="knowledge/积分理解.md" />);

    await expectLiveEditor();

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
    const searchInput = screen.getByPlaceholderText("搜索…");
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
    await expectLiveEditor();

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

  it("opens unified practice view and hides editor card preview tab", async () => {
    const backend = new MemoryBackendAdapter({
      "check/微积分卡.md":
        "#flashcards/微积分\n\n为什么积分区域要一分为二？::因为上边界分段切换。\n",
    });

    render(<App backend={backend} initialNotePath="check/微积分卡.md" />);

    await waitFor(() => {
      expect(screen.getByTestId("nav-practice")).toBeInTheDocument();
    });

    // Note editor stays focused on notes & backlinks without the legacy card preview tab
    expect(screen.queryByRole("button", { name: "卡片预览" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /反链/ })).toBeInTheDocument();

    // Top-left rail opens full Unified Practice view cleanly
    fireEvent.click(screen.getByTestId("nav-practice"));
    await waitFor(() => {
      expect(screen.getByTestId("practice-dashboard")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "题库刷题" })).toBeInTheDocument();
    });
  });

  it("首页同时展示统一练习和英语任务，可以添加并勾选手动待办", async () => {
    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId("home-view")).toBeInTheDocument();
    });
    expect(screen.getByText("今日待办")).toBeInTheDocument();
    expect(screen.getByTestId("practice-todo-section")).toBeInTheDocument();
    expect(await screen.findByText("微积分")).toBeInTheDocument();
    expect(screen.queryByText(/张到期/)).not.toBeInTheDocument();
    expect(screen.queryByText(/道错题/)).not.toBeInTheDocument();
    expect(screen.queryByText(/个题组/)).not.toBeInTheDocument();
    expect(screen.getByTestId("english-todo-section")).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "英语单词" })).toBeInTheDocument();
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
    expect(todoCheckbox).not.toBeChecked();
    fireEvent.click(todoCheckbox);
    expect(todoCheckbox).toBeChecked();
  });

  it("勾选学科更新待刷数，从首页进入统一练习后可以返回", async () => {
    render(<App />);
    const practiceRequests = () =>
      vi
        .mocked(fetch)
        .mock.calls.map(([url]) => String(url))
        .filter((url) => url.includes("/api/practice/bootstrap"));
    await screen.findByText("225 项待练");
    const calcCheck = await screen.findByRole("checkbox", { name: "标记学科「微积分」已完成" });
    expect(screen.getByText("微积分")).toBeInTheDocument();
    expect(screen.queryByText(/个题组/)).not.toBeInTheDocument();
    expect(practiceRequests()).toEqual(["/api/practice/bootstrap?source=mock&summary=1"]);
    fireEvent.click(calcCheck);
    expect(screen.getByText("考研 408")).toBeInTheDocument();
    expect(screen.queryByText(/张到期/)).not.toBeInTheDocument();

    // Launch Unified PracticeView from Home
    fireEvent.click(screen.getByTestId("home-start-practice"));
    await waitFor(() => {
      expect(screen.getByTestId("practice-dashboard")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "题库刷题" })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "首页" }));
    expect(await screen.findByTestId("home-view")).toBeInTheDocument();
    expect(screen.getByLabelText("标记学科「微积分」已完成")).toBeChecked();
    fireEvent.click(screen.getByTestId("home-start-practice"));
    await screen.findByTestId("practice-dashboard");
    expect(practiceRequests()).toEqual([
      "/api/practice/bootstrap?source=mock&summary=1",
      "/api/practice/bootstrap?source=mock",
    ]);
  });

  it("今日进度只统计真实题库，切换题库后保留英语和手动待办的勾选", async () => {
    render(<App />);
    const progress = await screen.findByLabelText("今日完成进度");
    fireEvent.click(await screen.findByLabelText("标记今日英语单词待刷已完成"));
    const input = screen.getByLabelText("添加今日待办");
    fireEvent.change(input, { target: { value: "复盘" } });
    fireEvent.submit(input.closest("form")!);
    fireEvent.click(screen.getByLabelText("切换待办「复盘」状态"));
    const subject = "标记学科「微积分」已完成";
    fireEvent.click(await screen.findByLabelText(subject));
    expect(progress).toHaveTextContent("已完成 2 / 2");

    fireEvent.click(screen.getByRole("button", { name: "模拟库，切到真实库" }));
    expect(await screen.findByLabelText(subject)).not.toBeChecked();
    expect(progress).toHaveTextContent("已完成 2 / 4");
    fireEvent.click(screen.getByLabelText(subject));
    expect(progress).toHaveTextContent("已完成 3 / 4");

    fireEvent.click(screen.getByRole("button", { name: "真实库，切到模拟库" }));
    expect(await screen.findByLabelText(subject)).not.toBeChecked();
    expect(progress).toHaveTextContent("已完成 2 / 2");
  });

  it("切换题库后忽略迟到的模拟库响应，保留真实库的选择", async () => {
    let finishMock!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      finishMock = resolve;
    });
    const original = fetch;
    vi.stubGlobal("fetch", (input: RequestInfo | URL) =>
      String(input).includes("/api/practice/bootstrap?source=mock") ? pending : original(input),
    );
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "模拟库，切到真实库" }));
    await screen.findByText("微积分");

    await act(async () => finishMock(Response.json(makeMockPracticePayload("mock"))));
    expect(localStorage.getItem("practice-workbench-source")).toBe("vault");
    expect(screen.getByRole("button", { name: "真实库，切到模拟库" })).toBeInTheDocument();
  });

  it("切换失败时隐藏旧题库，重试读取所选题库并在成功后保存选择", async () => {
    render(<App />);
    await screen.findByText("微积分");
    vi.mocked(fetch).mockRejectedValueOnce(new Error("题库暂不可用"));
    fireEvent.click(screen.getByRole("button", { name: "模拟库，切到真实库" }));
    await screen.findByText(/题库暂不可用/);
    expect(screen.queryByText("微积分")).not.toBeInTheDocument();
    expect(localStorage.getItem("practice-workbench-source")).toBe("mock");

    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await screen.findByText("微积分");
    expect(localStorage.getItem("practice-workbench-source")).toBe("vault");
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
    await expectLiveEditor();
    expect(screen.getByTestId("note-drawer")).toBeInTheDocument();
    expect(screen.getByTestId("english-view")).toBeInTheDocument();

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

  it("opens local folder from note drawer without changing the English service", async () => {
    vi.stubGlobal("showDirectoryPicker", async () => ({
      name: "empty-notes",
      async *entries() {
        yield* [];
      },
    }));
    render(<App />);
    expect(await screen.findByText("微积分")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("open-md-editor-icon"));
    fireEvent.click(await screen.findByTestId("drawer-choose-vault"));
    expect(await screen.findByText("切换目录")).toBeInTheDocument();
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

  it("keeps a live summary, disables mismatched external link, and opens native English view without iframe", async () => {
    mockProjects({ status: "mismatch" });
    render(<App />);
    expect(await screen.findByText("225 项待练")).toBeInTheDocument();
    expect(screen.getByTestId("home-start-english")).toBeEnabled();
    expect(screen.getByText("地址不匹配").closest("a")).not.toHaveAttribute("href");
    fireEvent.click(screen.getByRole("button", { name: "英语" }));
    expect(await screen.findByTestId("eng-skill-hub")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /完整版/ })).not.toBeInTheDocument();
    expect(document.querySelector("iframe")).toBeNull();
  });
  it("opens native English view offline state with external fallback when API is down", async () => {
    mockProjects({ live: false });
    render(<App />);
    expect(await screen.findByText("请检查英语 API。")).toBeInTheDocument();
    expect(screen.queryByRole("progressbar", { name: "今日计划完成度" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("home-start-english"));
    expect(await screen.findByText("英语服务未连接")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /完整版/ })).toHaveAttribute(
      "href",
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
    expect(screen.getByTestId("insights-strategies")).toBeInTheDocument();
    expect(screen.getByTestId("insights-strategy-fsrs")).toHaveTextContent("新卡 1");
    expect(screen.getByTestId("insights-strategy-once")).toHaveTextContent("共 0 题");
    expect(screen.getByTestId("insights-cards-mastery")).toBeInTheDocument();
    expect(screen.getByTestId("insights-english-radar")).toBeInTheDocument();
    expect(screen.getByTestId("insights-forecast")).toBeInTheDocument();
    expect(screen.getByTestId("insights-mistake-causes")).toBeInTheDocument();
    expect(screen.queryByTestId("insights-mistakes-row")).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "总忘的知识卡" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "总错的英语词" })).not.toBeInTheDocument();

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

    // Click an English mistake cause -> jumps to English view
    fireEvent.click(screen.getByRole("button", { name: /词义记混/ }));
    await waitFor(() => {
      expect(screen.getByTestId("english-view")).toBeInTheDocument();
    });

    // Return to Overview, switch Mistake Causes -> 卡片学科, click deck -> jumps to PracticeView
    fireEvent.click(screen.getByTestId("nav-insights"));
    await waitFor(() => {
      expect(screen.getByTestId("insights-view")).toBeInTheDocument();
    });
    const cardCauseTab = screen.getByRole("tab", { name: "卡片学科" });
    fireEvent.click(cardCauseTab);
    expect(cardCauseTab).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText(/知识卡遗忘/)).toBeInTheDocument();
    fireEvent.click(
      screen
        .getByTestId("insights-mistake-causes")
        .querySelector("button.mw-ins-cause-row") as HTMLButtonElement,
    );
    await waitFor(() => {
      expect(screen.getByTestId("nav-practice")).toHaveAttribute("aria-current", "page");
      expect(screen.getByTestId("practice-dashboard")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "题库刷题" })).toBeInTheDocument();
    });
  });

  it("launches a strategy session directly from Learning Overview", async () => {
    render(<App />);
    await waitFor(() => {
      expect(screen.getByTestId("home-view")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId("nav-insights"));
    await waitFor(() => {
      expect(screen.getByTestId("insights-strategy-fsrs")).toBeInTheDocument();
    });

    fireEvent.click(
      screen.getByTestId("insights-strategy-fsrs").querySelector("button") as HTMLButtonElement,
    );
    await waitFor(() => {
      expect(screen.getByTestId("nav-practice")).toHaveAttribute("aria-current", "page");
      expect(screen.getByText("FSRS 复习")).toBeInTheDocument();
    });
    expect(screen.getByText(/二重积分何时把积分区域一分为二/)).toBeInTheDocument();
  });

  it("opens notes via Quick Open modal keyboard navigation without disrupting shell state", async () => {
    const backend = new MemoryBackendAdapter({
      "knowledge/积分理解.md": SAMPLE_NOTE_A,
      "knowledge/空间直线在平面上的正交投影.md": SAMPLE_NOTE_B,
    });

    render(<App backend={backend} initialNotePath="knowledge/积分理解.md" />);
    await expectLiveEditor();

    fireEvent.keyDown(window, { key: "p", metaKey: true });
    const dialog = await screen.findByRole("dialog", { name: "快速切换笔记" });
    const input = dialog.querySelector("input") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "正交投影" } });

    await waitFor(() => {
      expect(dialog).toHaveTextContent("空间直线在平面上的正交投影");
    });

    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "快速切换笔记" })).not.toBeInTheDocument();
      expect(screen.getByRole("tab", { name: /空间直线在平面上的正交投影/ })).toHaveAttribute(
        "aria-selected",
        "true",
      );
    });
  });

  it("preloads lazy panels cleanly and recovers from a failed preload", async () => {
    let attempts = 0;
    const Demo = ({ label }: { label: string }) => <div data-testid="preloaded-panel">{label}</div>;
    const Panel = loadPanel(async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("network hiccup");
      return Demo;
    });

    // First preload fails silently and clears pending state so retry succeeds
    await Panel.preload();
    expect(attempts).toBe(1);

    // Second preload caches the resolved component
    await Panel.preload();
    expect(attempts).toBe(2);

    // Subsequent mount renders immediately with no loading flash and no duplicate import
    render(<Panel label="ready" />);
    expect(screen.getByTestId("preloaded-panel")).toHaveTextContent("ready");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(attempts).toBe(2);
  });
});
