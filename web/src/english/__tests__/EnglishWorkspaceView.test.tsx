import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { EnglishWorkspaceView } from "../EnglishWorkspaceView";

async function advanceTime(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe("EnglishWorkspaceView", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("renders minimal 4+1 skill hub without course and completes reading task with inline word card", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/english/today?include_tasks=false")) {
        return Response.json({
          review_count: 230,
          weak_skill: "speaking",
          skill_counts: { reading: 179, listening: 28, spelling: 9, speaking: 14 },
          tasks: [],
        });
      }
      if (url.includes("/api/english/today?skill=reading")) {
        return Response.json({
          review_count: 230,
          weak_skill: "speaking",
          skill_counts: { reading: 179, listening: 28, spelling: 9, speaking: 14 },
          tasks: [
            {
              id: "task-r1",
              item_id: "item-1",
              item_text: "resilient",
              skill: "reading",
              task_type: "reading_choice",
              prompt: "resilient",
              correct_answer: "有韧性的",
              options: ["有韧性的", "犹豫的", "多余的", "冷漠的"],
              word_card_item: {
                id: "item-1",
                text: "resilient",
                meaning_zh: "有韧性的",
                phonetic: "/rɪˈzɪljənt/",
                phonetic_parts: [{ syllable: "re" }, { syllable: "sil" }, { syllable: "ient" }],
                example_sentence: "Communities proved resilient.",
                example_translation: "社区展现了韧性。",
                skills: { reading: 62 },
              },
            },
          ],
        });
      }
      if (url.includes("/api/english/tasks/task-r1/submit") && init?.method === "POST") {
        return Response.json({
          is_correct: true,
          feedback: "回答正确",
          correct_answer: "有韧性的",
          score_change: 9,
          skill: "reading",
          new_skill_score: 71,
          item_status: "learning",
          retry_required: false,
        });
      }
      if (url.includes("/api/english/pronunciation")) {
        return Response.json({ provider: "cache", word: "resilient", phonetics: [] });
      }
      return Response.json({}, { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<EnglishWorkspaceView onBackHome={vi.fn()} onRefreshSummary={vi.fn()} />);

    expect(await screen.findByRole("heading", { name: "英语练习" })).toBeInTheDocument();
    expect(screen.getByTestId("eng-skill-reading")).toHaveTextContent("179");
    expect(screen.getByTestId("eng-skill-spelling")).toHaveTextContent("9");
    expect(screen.getByTestId("eng-skill-mixed")).toHaveTextContent("230");
    expect(screen.getByRole("button", { name: /先练口语（14 题）/ })).toBeInTheDocument();
    expect(screen.queryByText("课程")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("eng-skill-reading"));
    expect(await screen.findByTestId("eng-session-reading")).toBeInTheDocument();

    vi.useFakeTimers();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /有韧性的/ }));
    });
    const card = screen.getByTestId("eng-inline-word-card");
    expect(card).toHaveTextContent("62 → 71");
    expect(card).toHaveTextContent("+9");

    // Correct answers automatically advance to the next item / round complete.
    await advanceTime(699);
    expect(screen.getByTestId("eng-session-reading")).toBeInTheDocument();
    await advanceTime(1);
    expect(screen.getByTestId("eng-round-complete")).toBeInTheDocument();
  });

  it("keeps listening retries, speaking ratings and usage answers distinct in a mixed round", async () => {
    const word = { id: "word", text: "focus", meaning_zh: "专注", skills: { speaking: 20 } };
    const task = {
      item_id: word.id,
      word_card_item: word,
      prompt: "专注",
      correct_answer: "focus",
    };
    const tasks = [
      {
        ...task,
        id: "listen",
        skill: "listening",
        task_type: "listening_choice",
        prompt: "",
        correct_answer: "专注",
        options: ["专注", "分散", "接受"],
        source_audio_url: "/api/english/audio/focus",
      },
      { ...task, id: "speak", skill: "speaking", task_type: "speaking_self_check" },
      { ...task, id: "usage", skill: "usage", task_type: "usage_self_check" },
    ];
    const answers: unknown[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/today")) return Response.json({ tasks, skill_counts: {} });
      if (url.includes("/submit")) {
        answers.push(JSON.parse(String(init?.body)));
        if (answers.length === 1) return Response.json({ error: "提交失败" }, { status: 503 });
        return Response.json({
          is_correct: false,
          correct_answer: "专注",
          new_skill_score: 17,
          score_change: -3,
          linked_skill: "reading",
          linked_score_change: -1,
        });
      }
      if (url.includes("/items/")) return Response.json(word);
      return Response.json({ phonetics: [] });
    });

    render(
      <EnglishWorkspaceView initialSkill="mixed" onBackHome={vi.fn()} onRefreshSummary={vi.fn()} />,
    );
    const listening = await screen.findByTestId("eng-session-listening");
    expect(listening.querySelector("audio")?.src).toContain("/api/english/audio/focus");
    expect(screen.queryByText("focus")).not.toBeInTheDocument();
    fireEvent.keyDown(window, { key: "2" });
    fireEvent.click(await screen.findByRole("button", { name: "重试" }));
    expect(await screen.findByTestId("eng-inline-word-card")).toHaveTextContent("阅读 -1");
    expect(screen.getByRole("button", { name: /分散/ })).toHaveClass("is-wrong");
    expect(screen.getByRole("button", { name: /专注/ })).toHaveClass("is-correct");
    expect(screen.getByRole("button", { name: /接受/ })).toHaveClass("is-muted");
    expect(answers).toEqual([{ user_answer: "分散" }, { user_answer: "分散" }]);

    fireEvent.keyDown(window, { key: "Enter" });
    expect(screen.queryByTestId("eng-inline-word-card")).not.toBeInTheDocument();
    fireEvent.keyDown(window, { key: " " });
    expect(screen.getByTestId("eng-inline-word-card")).toHaveTextContent("20 → 20");
    fireEvent.keyDown(window, { key: "2" });
    fireEvent.click(await screen.findByRole("button", { name: "下一题" }));
    expect(answers[2]).toEqual({ self_rating: "failed" });

    fireEvent.change(screen.getByLabelText("造句"), { target: { value: "I can focus." } });
    fireEvent.click(screen.getByRole("button", { name: "开始自评" }));
    fireEvent.click(screen.getByRole("button", { name: "基本可用" }));
    const usage = await screen.findByTestId("eng-inline-word-card");
    expect(usage).toHaveTextContent("20 → 17");
    expect(usage).not.toHaveTextContent("阅读 -1");
    expect(answers[3]).toEqual({ user_answer: "I can focus.", self_rating: "almost" });
  });

  it("handles spelling wrong answer diff and unlocks continue after rewrite", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/english/today?include_tasks=false")) {
        return Response.json({
          review_count: 1,
          weak_skill: "spelling",
          skill_counts: { reading: 0, listening: 0, spelling: 1, speaking: 0 },
          tasks: [],
        });
      }
      if (url.includes("/api/english/today?skill=spelling")) {
        return Response.json({
          review_count: 1,
          weak_skill: "spelling",
          skill_counts: { reading: 0, listening: 0, spelling: 1, speaking: 0 },
          tasks: [
            {
              id: "task-s1",
              item_id: "item-2",
              item_text: "approach",
              skill: "spelling",
              task_type: "spelling_input",
              prompt: "方法；接近",
              correct_answer: "approach",
              example_sentence: "We need a practical approach.",
              example_translation: "我们需要务实的方法。",
              word_card_item: {
                id: "item-2",
                text: "approach",
                meaning_zh: "方法；接近",
                phonetic: "/əˈproʊtʃ/",
                skills: { spelling: 54 },
              },
            },
          ],
        });
      }
      if (url.includes("/api/english/tasks/task-s1/submit") && init?.method === "POST") {
        return Response.json({
          is_correct: false,
          feedback: "再试一次",
          correct_answer: "approach",
          score_change: -5,
          skill: "spelling",
          new_skill_score: 49,
          item_status: "learning",
          retry_required: true,
          retry_task_id: "task-s1-retry",
        });
      }
      if (url.includes("/api/practice/otd/status")) {
        return Response.json({ enabled: false, available: false });
      }
      if (url.includes("/api/english/pronunciation")) {
        return Response.json({ provider: "cache", word: "approach", phonetics: [] });
      }
      return Response.json({}, { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <EnglishWorkspaceView
        initialSkill="spelling"
        onInitialSkillHandled={vi.fn()}
        onBackHome={vi.fn()}
        onRefreshSummary={vi.fn()}
      />,
    );

    expect(await screen.findByTestId("eng-tablet-spelling-pad")).toBeInTheDocument();
    const sheet = screen.getByTestId("eng-spelling-sheet");
    expect(sheet.querySelectorAll("svg.eng-guide-svg line")).toHaveLength(1);
    expect(screen.queryByRole("toolbar", { name: "书写工具" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "四线" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "提交" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "不会" })).not.toBeInTheDocument();

    const surface = await within(sheet).findByTestId("ink-surface");
    fireEvent.pointerDown(surface, {
      pointerType: "pen",
      pointerId: 42,
      button: 1,
      buttons: 4,
      clientX: 200,
      clientY: 100,
    });
    fireEvent.pointerUp(surface, {
      pointerType: "pen",
      pointerId: 42,
      button: 1,
      buttons: 0,
      clientX: 200,
      clientY: 100,
    });
    const radial = screen.getByTestId("eng-radial-menu");
    expect(radial).toHaveAttribute("data-radial-mode", "pinned");
    expect(screen.getByRole("menuitem", { name: "提交拼写" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "不会" })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("eng-radial-menu")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "切到键盘" }));
    const input = screen.getByLabelText("拼写英文");
    fireEvent.change(input, { target: { value: "aproach" } });
    vi.useFakeTimers();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "提交拼写" }));
    });
    expect(screen.getByTestId("eng-inline-word-card")).toBeInTheDocument();
    expect(screen.getByLabelText("正确拼写 approach")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重写后继续" })).toBeDisabled();

    // Waiting alone cannot skip a required rewrite.
    await advanceTime(2000);
    expect(screen.getByText("拼写 · 1 / 2")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("拼写英文"), { target: { value: "approach" } });
    expect(screen.getByRole("button", { name: "下一题" })).toBeEnabled();

    await advanceTime(649);
    expect(screen.getByText("拼写 · 1 / 2")).toBeInTheDocument();
    await advanceTime(1);
    expect(screen.getByText("拼写 · 2 / 2")).toBeInTheDocument();
    expect(screen.getByLabelText("拼写英文")).toHaveValue("");
    expect(screen.queryByTestId("eng-inline-word-card")).not.toBeInTheDocument();
  });
});
