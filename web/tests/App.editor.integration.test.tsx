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

describe("学习工作台（笔记编辑器与概览）", () => {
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
      expect(screen.getByText(/反向链接（1）/)).toBeInTheDocument();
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
    const searchInput = screen.getByPlaceholderText("搜索笔记…");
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
    fireEvent.click(screen.getByRole("button", { name: "改用外部版本" }));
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
    expect(screen.getByRole("button", { name: /^反向链接（/ })).toBeInTheDocument();

    // Top-left rail opens full Unified Practice view cleanly
    fireEvent.click(screen.getByTestId("nav-practice"));
    await waitFor(() => {
      expect(screen.getByTestId("practice-dashboard")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "题库" })).toBeInTheDocument();
    });
  });

  it("renders Learning Overview as a flat display-only dashboard without redundant clicks or tabs", async () => {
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
    const strategies = screen.getByTestId("insights-strategies");
    const fsrsCard = screen.getByTestId("insights-strategy-fsrs");
    const onceCard = screen.getByTestId("insights-strategy-once");
    const cardsMastery = screen.getByTestId("insights-cards-mastery");
    const englishRadar = screen.getByTestId("insights-english-radar");
    const forecast = screen.getByTestId("insights-forecast");
    const mistakes = screen.getByTestId("insights-mistake-causes");

    expect(fsrsCard).toHaveTextContent("新卡 1");
    expect(onceCard).toHaveTextContent("共 0");
    expect(screen.queryByTestId("insights-fsrs-decks")).not.toBeInTheDocument();
    expect(screen.queryByText(/模拟数据/)).not.toBeInTheDocument();
    expect(screen.queryByTestId("insights-mistakes-row")).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "总忘的知识卡" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "总错的英语词" })).not.toBeInTheDocument();

    // Verify zero past-time vanity metrics (no heatmap, no streaks, no duration, no retention jargon)
    expect(screen.queryByText(/保持率/)).not.toBeInTheDocument();
    expect(screen.queryByText(/学习时长/)).not.toBeInTheDocument();
    expect(screen.queryByText(/热力图/)).not.toBeInTheDocument();
    expect(screen.queryByText(/连续 \d+ 天/)).not.toBeInTheDocument();

    // Both cards and English forecasts and mistakes are displayed simultaneously with zero tabs
    expect(forecast).toHaveTextContent(/7 天/);
    expect(forecast).toHaveTextContent(/14 天/);
    expect(mistakes).toHaveTextContent("英语");
    expect(mistakes).toHaveTextContent("词义记混");
    expect(mistakes).toHaveTextContent("卡片");
    expect(mistakes).toHaveTextContent("微积分");
    expect(screen.getByTestId("insights-view").querySelectorAll('[role="tab"]')).toHaveLength(0);

    // Pure display cards: no jump buttons or clickable rows inside any data card
    for (const card of [strategies, cardsMastery, englishRadar, forecast, mistakes]) {
      expect(card.querySelectorAll("button")).toHaveLength(0);
    }

    // Header keeps only the quiet vault/mock source switch
    const sourceSwitch = screen.getByRole("group", { name: "题库数据源" });
    const mockBtn = sourceSwitch.querySelectorAll("button")[1];
    const vaultBtn = sourceSwitch.querySelectorAll("button")[0];
    expect(mockBtn).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(vaultBtn);
    await waitFor(() => {
      expect(vaultBtn).toHaveAttribute("aria-pressed", "true");
    });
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
