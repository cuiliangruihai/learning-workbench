import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { App } from "@/App";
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

async function expectLiveEditor() {
  // The mode switch appears once the note is open and the lazy editor has started loading.
  // Let Vitest finish the cold CodeMirror import outside the DOM query's timeout.
  await screen.findByRole("group", { name: /编辑模式$/ });
  await act(vi.dynamicImportSettled);
  expect(await screen.findByTestId("editorial-editor")).toBeInTheDocument();
}

describe("学习工作台", () => {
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
    expect(await screen.findByRole("heading", { name: "英语练习" })).toBeInTheDocument();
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
      expect(screen.getByRole("button", { name: "题库" })).toBeInTheDocument();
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
    const progress = await screen.findByLabelText(/今日已完成/);
    fireEvent.click(await screen.findByLabelText("标记今日英语练习已完成"));
    const input = screen.getByLabelText("添加今日待办");
    fireEvent.change(input, { target: { value: "复盘" } });
    fireEvent.submit(input.closest("form")!);
    fireEvent.click(screen.getByLabelText("切换待办「复盘」状态"));
    const subject = "标记学科「微积分」已完成";
    fireEvent.click(await screen.findByLabelText(subject));
    expect(progress).toHaveTextContent("已完成 2 / 2");

    fireEvent.click(screen.getByRole("button", { name: "模拟演练库，切换到真实题库" }));
    expect(await screen.findByLabelText(subject)).not.toBeChecked();
    expect(progress).toHaveTextContent("已完成 2 / 4");
    fireEvent.click(screen.getByLabelText(subject));
    expect(progress).toHaveTextContent("已完成 3 / 4");

    fireEvent.click(screen.getByRole("button", { name: "真实题库，切换到模拟演练库" }));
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
    fireEvent.click(await screen.findByRole("button", { name: "模拟演练库，切换到真实题库" }));
    await screen.findByText("微积分");

    await act(async () => finishMock(Response.json(makeMockPracticePayload("mock"))));
    expect(localStorage.getItem("practice-workbench-source")).toBe("vault");
    expect(screen.getByRole("button", { name: "真实题库，切换到模拟演练库" })).toBeInTheDocument();
  });

  it("切换失败时隐藏旧题库，重试读取所选题库并在成功后保存选择", async () => {
    render(<App />);
    await screen.findByText("微积分");
    vi.mocked(fetch).mockRejectedValueOnce(new Error("题库暂不可用"));
    fireEvent.click(screen.getByRole("button", { name: "模拟演练库，切换到真实题库" }));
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
    fireEvent.click(screen.getByRole("button", { name: "英语练习" }));
    expect(await screen.findByTestId("eng-skill-hub")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /打开词汇内化/ })).not.toBeInTheDocument();
    expect(document.querySelector("iframe")).toBeNull();
  });
  it("opens native English view offline state with external fallback when API is down", async () => {
    mockProjects({ live: false });
    render(<App />);
    expect(await screen.findByText("请检查英语 API。")).toBeInTheDocument();
    expect(screen.queryByRole("progressbar", { name: "今日计划完成度" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("home-start-english"));
    expect(await screen.findByText("无法加载英语任务")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /打开词汇内化/ })).toHaveAttribute(
      "href",
      "http://localhost:6789/",
    );
  });
});
