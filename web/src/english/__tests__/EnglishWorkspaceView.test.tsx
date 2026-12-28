import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { EnglishWorkspaceView } from "../EnglishWorkspaceView";

async function advanceTwoSeconds() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000);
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

    expect(await screen.findByRole("heading", { name: "按技能练一练" })).toBeInTheDocument();
    expect(screen.getByTestId("eng-skill-reading")).toHaveTextContent("179");
    expect(screen.getByTestId("eng-skill-spelling")).toHaveTextContent("9");
    expect(screen.getByTestId("eng-skill-mixed")).toHaveTextContent("230");
    expect(screen.getByRole("button", { name: /优先补弱：口语（14 道）/ })).toBeInTheDocument();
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
    await advanceTwoSeconds();
    expect(screen.getByTestId("eng-round-complete")).toBeInTheDocument();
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
    expect(screen.getByRole("menuitem", { name: "提交" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "不会" })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("eng-radial-menu")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "键盘" }));
    const input = screen.getByLabelText("拼写英文");
    fireEvent.change(input, { target: { value: "aproach" } });
    vi.useFakeTimers();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "提交" }));
    });
    expect(screen.getByTestId("eng-inline-word-card")).toBeInTheDocument();
    expect(screen.getByLabelText("正确拼写 approach")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "先重写一遍" })).toBeDisabled();

    // Waiting alone cannot skip a required rewrite.
    await advanceTwoSeconds();
    expect(screen.getByText("拼写 · 1 / 2")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("拼写英文"), { target: { value: "approach" } });
    expect(screen.getByRole("button", { name: "下一题" })).toBeEnabled();

    await advanceTwoSeconds();
    expect(screen.getByText("拼写 · 2 / 2")).toBeInTheDocument();
    expect(screen.getByLabelText("拼写英文")).toHaveValue("");
    expect(screen.queryByTestId("eng-inline-word-card")).not.toBeInTheDocument();
  });
});
