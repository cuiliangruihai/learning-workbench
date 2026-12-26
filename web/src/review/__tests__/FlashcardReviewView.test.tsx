import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { clearTrajectoryForTest, getRecentTrajectory } from "@/analytics";
import { MemoryBackendAdapter, type WorkbenchBackend } from "@/contracts/ipc";
import type {
  DeckSummary,
  Fsrs7ScheduleSnapshot,
  ParsedFlashcard,
  ReviewQueueResponse,
  ReviewSessionSettings,
} from "@/contracts/types";
import { FlashcardReviewView } from "../FlashcardReviewView";
import { ReviewScratchpad } from "../ReviewScratchpad";

afterEach(() => {
  cleanup();
  clearTrajectoryForTest();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const SAMPLE_SCHEDULE: Fsrs7ScheduleSnapshot = {
  cardId: "check/高等数学.md::^sr-id-math1::0",
  dueAtMs: Date.now() - 3600_000,
  dueIso: new Date(Date.now() - 3600_000).toISOString(),
  scheduledDays: 4,
  stability: 6.42,
  stabilityFast: 5.13,
  difficulty: 4.25,
  state: 2,
  reps: 3,
  lapses: 0,
  learningStep: 0,
  lastReviewAtMs: Date.now() - 4 * 86_400_000,
  lastReviewIso: new Date(Date.now() - 4 * 86_400_000).toISOString(),
  retrievability: 0.88,
  algorithm: "fsrs7",
};

const HARMONY_CARD: ParsedFlashcard = {
  id: "check/鸿蒙基础.md::^sr-id-hm1::0",
  notePath: "check/鸿蒙基础.md",
  blockId: "^sr-id-hm1",
  cardIndexInQuestion: 0,
  deckPath: "#flashcards/移动终端开发/01-初识鸿蒙",
  cardType: "single",
  context: "鸿蒙基础 > ArkTS 装饰器",
  front: "`@State` 与 `@Prop` 的核心区别是什么？公式 $\\Delta t > 0$",
  back: "`@State` 拥有组件内部状态；`@Prop` 为父到子单向同步。",
  startLine: 12,
  endLine: 12,
  separatorLine: 12,
  audioEmbeds: [],
  knowledgeLinks: ["knowledge/ArkTS状态管理.md"],
  schedule: SAMPLE_SCHEDULE,
  status: "due",
};

const MATH_CARD: ParsedFlashcard = {
  id: "check/高等数学.md::^sr-id-math1::0",
  notePath: "check/高等数学.md",
  blockId: "^sr-id-math1",
  cardIndexInQuestion: 0,
  deckPath: "#flashcards/数学/积分",
  cardType: "multi",
  context: "高等数学 > 换元积分法",
  front: "计算定积分 $\\int_0^1 x e^{x^2}\\,dx$ 时需要注意什么？",
  back: "令 $u = x^2$，**同时变换积分上下限** $0 \\to 1$，得 $\\frac{1}{2}(e - 1)$。",
  startLine: 25,
  endLine: 29,
  separatorLine: 27,
  audioEmbeds: [],
  knowledgeLinks: ["knowledge/定积分换元法.md"],
  schedule: SAMPLE_SCHEDULE,
  status: "due",
};

const PHONETIC_CARD: ParsedFlashcard = {
  id: "check/英语音标双向复习卡.md::^sr-id-fKwVqrSrXt7A5fttHxP5Qb::0",
  notePath: "check/英语音标双向复习卡.md",
  blockId: "^sr-id-fKwVqrSrXt7A5fttHxP5Qb",
  cardIndexInQuestion: 0,
  deckPath: "#flashcards/英语音标",
  cardType: "single",
  context: "英语音标双向复习卡 > 长元音",
  front: "/i:/",
  back: "![[assets/phonetic/phonetic-1.mp3]]挨ei 一声的",
  startLine: 8,
  endLine: 8,
  separatorLine: 8,
  audioEmbeds: ["assets/phonetic/phonetic-1.mp3"],
  knowledgeLinks: [],
  schedule: null,
  status: "new",
};

const NESTED_DECKS: DeckSummary[] = [
  {
    path: "#flashcards/移动终端开发",
    name: "移动终端开发",
    depth: 0,
    dueCount: 1,
    newCount: 0,
    learningCount: 0,
    totalCount: 1,
    children: [
      {
        path: "#flashcards/移动终端开发/01-初识鸿蒙",
        name: "01-初识鸿蒙",
        depth: 1,
        dueCount: 1,
        newCount: 0,
        learningCount: 0,
        totalCount: 1,
        children: [],
      },
    ],
  },
  {
    path: "#flashcards/数学",
    name: "数学",
    depth: 0,
    dueCount: 1,
    newCount: 0,
    learningCount: 1,
    totalCount: 2,
    children: [
      {
        path: "#flashcards/数学/积分",
        name: "积分",
        depth: 1,
        dueCount: 1,
        newCount: 0,
        learningCount: 1,
        totalCount: 2,
        children: [],
      },
    ],
  },
  {
    path: "#flashcards/英语音标",
    name: "英语音标",
    depth: 0,
    dueCount: 0,
    newCount: 1,
    learningCount: 0,
    totalCount: 1,
    children: [],
  },
];

function createReviewBackend(options?: {
  decks?: DeckSummary[];
  cardsByDeck?: Record<string, ParsedFlashcard[]>;
  initialScratch?: string;
  settings?: Partial<ReviewSessionSettings>;
}) {
  const base = new MemoryBackendAdapter();
  const decks = options?.decks ?? NESTED_DECKS;
  const allCards = options?.cardsByDeck?.__all__ ?? [HARMONY_CARD, MATH_CARD, PHONETIC_CARD];
  const cardsByDeck: Record<string, ParsedFlashcard[]> = {
    __all__: allCards,
    "#flashcards/移动终端开发": [HARMONY_CARD],
    "#flashcards/移动终端开发/01-初识鸿蒙": [HARMONY_CARD],
    "#flashcards/数学": [MATH_CARD],
    "#flashcards/数学/积分": [MATH_CARD],
    "#flashcards/英语音标": [PHONETIC_CARD],
    ...(options?.cardsByDeck ?? {}),
  };

  let currentSettings: ReviewSessionSettings = {
    ratingMode: "again-good",
    showIntervals: false,
    autoPlayAudio: true,
    desiredRetention: 0.9,
    maximumInterval: 36525,
    ...(options?.settings ?? {}),
  };

  if (options?.initialScratch !== undefined) {
    void base.writeReviewScratch(options.initialScratch);
  }

  const listReviewDecks = vi.fn(async () => decks);

  const getReviewQueue = vi.fn(
    async (deckPath?: string | null, cram = false): Promise<ReviewQueueResponse> => {
      const cards = deckPath ? (cardsByDeck[deckPath] ?? []) : cardsByDeck.__all__;
      return {
        deckPath: deckPath ?? "#flashcards",
        cram,
        dueCount: cards.filter((c) => c.status === "due").length,
        newCount: cards.filter((c) => c.status === "new").length,
        learningCount: cards.filter((c) => c.status === "learning").length,
        cards: cards.map((c) => ({ ...c })),
        settings: { ...currentSettings },
      };
    },
  );

  const rateFlashcard = vi.fn(
    async (input: Parameters<NonNullable<WorkbenchBackend["rateFlashcard"]>>[0]) => {
      return base.rateFlashcard(input);
    },
  );

  const undoLastRating = vi.fn(async () => SAMPLE_SCHEDULE);

  const updateReviewSettings = vi.fn(async (patch: Partial<ReviewSessionSettings>) => {
    currentSettings = { ...currentSettings, ...patch };
    return { ...currentSettings };
  });

  const readReviewScratch = vi.fn(async () => base.readReviewScratch());
  const writeReviewScratch = vi.fn(async (content: string) => base.writeReviewScratch(content));
  const createLearningAttempt = vi.fn(
    async (input: Parameters<NonNullable<WorkbenchBackend["createLearningAttempt"]>>[0]) =>
      base.createLearningAttempt(input),
  );
  const resolveAssetUrl = vi.fn(
    async (relPath: string, fromNotePath?: string) =>
      `asset://localhost/${fromNotePath ? `${fromNotePath.split("/")[0]}/` : ""}${relPath}`,
  );

  const backend: WorkbenchBackend = {
    kind: base.kind,
    getDefaultVaultPath: base.getDefaultVaultPath.bind(base),
    getVaultStats: base.getVaultStats.bind(base),
    openVault: base.openVault.bind(base),
    listNotes: base.listNotes.bind(base),
    listFolder: base.listFolder.bind(base),
    readNote: base.readNote.bind(base),
    writeNote: base.writeNote.bind(base),
    createNote: base.createNote.bind(base),
    renamePath: base.renamePath.bind(base),
    movePath: base.movePath.bind(base),
    trashPath: base.trashPath.bind(base),
    searchVault: base.searchVault.bind(base),
    getAllProperties: base.getAllProperties.bind(base),
    getBacklinks: base.getBacklinks.bind(base),
    parseNoteCards: base.parseNoteCards.bind(base),
    onVaultChange: base.onVaultChange.bind(base),
    onReviewStateChange: base.onReviewStateChange.bind(base),
    listReviewDecks,
    getReviewQueue,
    rateFlashcard,
    undoLastRating,
    updateReviewSettings,
    readReviewScratch,
    writeReviewScratch,
    createLearningAttempt,
    resolveAssetUrl,
  };

  return {
    backend,
    spies: {
      listReviewDecks,
      getReviewQueue,
      rateFlashcard,
      undoLastRating,
      updateReviewSettings,
      readReviewScratch,
      writeReviewScratch,
      createLearningAttempt,
      resolveAssetUrl,
    },
  };
}

describe("FlashcardReviewView & ReviewScratchpad", () => {
  it("1. loads nested deck tree, supports collapse/expand, and switching decks updates the queue", async () => {
    const { backend, spies } = createReviewBackend();
    const onOpenSourceNote = vi.fn();

    render(<FlashcardReviewView backend={backend} onOpenSourceNote={onOpenSourceNote} />);

    await waitFor(() => {
      expect(screen.getByTestId("review-card-front")).toHaveTextContent("@State");
    });

    // Nested decks & root are visible
    expect(screen.getByText("全部卡组")).toBeInTheDocument();
    expect(screen.getByText("移动终端开发")).toBeInTheDocument();
    expect(screen.getByText("01-初识鸿蒙")).toBeInTheDocument();
    expect(screen.getByText("英语音标")).toBeInTheDocument();

    // KaTeX rendered in card front
    expect(screen.getByTestId("review-card-front").querySelector(".katex")).not.toBeNull();

    // Collapse & re-expand nested parent deck
    fireEvent.click(screen.getByRole("button", { name: "折叠 移动终端开发" }));
    expect(screen.queryByText("01-初识鸿蒙")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "展开 移动终端开发" }));
    expect(screen.getByText("01-初识鸿蒙")).toBeInTheDocument();

    // Switch deck to 英语音标
    fireEvent.click(screen.getByRole("button", { name: /英语音标/ }));
    await waitFor(() => {
      expect(spies.getReviewQueue).toHaveBeenCalledWith("#flashcards/英语音标", false);
      expect(screen.getByTestId("review-card-front")).toHaveTextContent("/i:/");
    });

    // Source note jump button calls onOpenSourceNote with path and line
    fireEvent.click(screen.getByRole("button", { name: /定位原题/ }));
    expect(onOpenSourceNote).toHaveBeenCalledWith("check/英语音标双向复习卡.md", 8);
  });

  it("2. supports two-button again-good keyboard flow (Space flips, 2 rates Good=3, 1 rates Again=1) and undo", async () => {
    const { backend, spies } = createReviewBackend();

    render(<FlashcardReviewView backend={backend} />);

    await waitFor(() => {
      expect(screen.getByTestId("review-card-front")).toHaveTextContent("@State");
    });
    expect(screen.getByTestId("review-card-counter")).toHaveTextContent("1 / 3");
    expect(screen.queryByTestId("review-card-back")).not.toBeInTheDocument();

    // Typing Space inside scratchpad textarea must NOT flip the card
    const scratchTextarea = screen.getByRole("textbox", { name: "复习草稿" });
    fireEvent.keyDown(scratchTextarea, { key: " ", code: "Space" });
    expect(screen.queryByTestId("review-card-back")).not.toBeInTheDocument();

    // Pressing Space outside input reveals the answer + FSRS-7 memory badge
    fireEvent.keyDown(window, { key: " ", code: "Space" });
    expect(screen.getByTestId("review-card-back")).toHaveTextContent("单向同步");
    expect(screen.getByTestId("fsrs-memory-badge")).toHaveTextContent("6.42d");
    expect(screen.getByTestId("fsrs-memory-badge")).toHaveTextContent("5.13d");
    expect(screen.getByTestId("fsrs-memory-badge")).toHaveTextContent("88%");

    // Default showIntervals is false -> no interval text shown on buttons
    const againBtn = screen.getByRole("button", { name: "Again (1)" });
    const goodBtn = screen.getByRole("button", { name: "Good (2)" });
    expect(againBtn).toHaveTextContent("答错");
    expect(goodBtn).toHaveTextContent("记得");
    expect(againBtn.querySelector(".mw-review-rate-interval")).toBeNull();

    // Press "2" -> rates Good (rating: 3)
    fireEvent.keyDown(window, { key: "2" });
    await waitFor(() => {
      expect(spies.rateFlashcard).toHaveBeenCalledWith(
        expect.objectContaining({
          cardId: HARMONY_CARD.id,
          rating: 3,
          cram: false,
        }),
      );
    });

    // Advances to second card (MATH_CARD)
    await waitFor(() => {
      expect(screen.getByTestId("review-card-front")).toHaveTextContent("计算定积分");
    });
    expect(screen.getByTestId("review-card-counter")).toHaveTextContent("2 / 3");

    // Flip second card with Space, then press "1" -> rates Again (rating: 1) & re-queues intra-session
    fireEvent.keyDown(window, { key: " ", code: "Space" });
    expect(screen.getByTestId("review-card-back")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "1" });
    await waitFor(() => {
      expect(spies.rateFlashcard).toHaveBeenLastCalledWith(
        expect.objectContaining({
          cardId: MATH_CARD.id,
          rating: 1,
          cram: false,
        }),
      );
    });
    await waitFor(() => {
      expect(screen.getByTestId("review-notice")).toHaveTextContent("已重新排入本轮学习队列");
    });

    // Undo last rating via button restores MATH_CARD
    fireEvent.click(screen.getByRole("button", { name: /撤销上一次评分/ }));
    await waitFor(() => {
      expect(spies.undoLastRating).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId("review-card-front")).toHaveTextContent("计算定积分");
    });
  });

  it("3. switches to hard-easy and four-button rating modes, updates visible buttons, shortcuts & interval visibility", async () => {
    const { backend, spies } = createReviewBackend();

    render(<FlashcardReviewView backend={backend} />);
    await waitFor(() => {
      expect(screen.getByTestId("review-card-front")).toHaveTextContent("@State");
    });

    // Switch to hard-easy mode
    fireEvent.click(screen.getByRole("button", { name: "难易" }));
    expect(spies.updateReviewSettings).toHaveBeenCalledWith({ ratingMode: "hard-easy" });

    // Flip card
    fireEvent.click(screen.getByTestId("review-reveal-btn"));
    expect(screen.getByRole("button", { name: "Hard (1)" })).toHaveTextContent("较难");
    expect(screen.getByRole("button", { name: "Easy (2)" })).toHaveTextContent("简单");
    expect(screen.queryByRole("button", { name: "Again (1)" })).not.toBeInTheDocument();

    // Press 1 -> Hard (rating: 2)
    fireEvent.keyDown(window, { key: "1" });
    await waitFor(() => {
      expect(spies.rateFlashcard).toHaveBeenCalledWith(
        expect.objectContaining({ cardId: HARMONY_CARD.id, rating: 2 }),
      );
    });

    // Switch to four-button mode & enable showIntervals
    await waitFor(() => {
      expect(screen.getByTestId("review-card-front")).toHaveTextContent("计算定积分");
    });
    fireEvent.click(screen.getByRole("button", { name: "四键" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "显示间隔" }));
    expect(spies.updateReviewSettings).toHaveBeenCalledWith({ ratingMode: "four-button" });
    expect(spies.updateReviewSettings).toHaveBeenCalledWith({ showIntervals: true });

    // Flip and verify all 4 buttons + interval labels appear
    fireEvent.keyDown(window, { key: "Enter" });
    expect(screen.getByRole("button", { name: "Again (1)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Hard (2)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Good (3)" })).toBeInTheDocument();
    const easyBtn = screen.getByRole("button", { name: "Easy (4)" });
    expect(easyBtn).toBeInTheDocument();
    expect(easyBtn.querySelector(".mw-review-rate-interval")).not.toBeNull();

    // Press 4 -> Easy (rating: 4)
    fireEvent.keyDown(window, { key: "4" });
    await waitFor(() => {
      expect(spies.rateFlashcard).toHaveBeenLastCalledWith(
        expect.objectContaining({ cardId: MATH_CARD.id, rating: 4 }),
      );
    });
  });

  it("4. ReviewScratchpad loads, edits, auto-saves debounced & on blur, clears, and supports Undo clear", async () => {
    const { backend, spies } = createReviewBackend({ initialScratch: "初始推导：u = x^2" });
    const onDraftChange = vi.fn();

    render(
      <ReviewScratchpad
        backend={backend}
        onDraftChange={onDraftChange}
        debounceMs={450}
        undoWindowMs={5000}
      />,
    );

    const textarea = screen.getByRole("textbox", { name: "复习草稿" }) as HTMLTextAreaElement;
    await waitFor(() => {
      expect(textarea.value).toBe("初始推导：u = x^2");
      expect(screen.getByTestId("review-scratchpad-status")).toHaveTextContent("已保存");
    });
    expect(onDraftChange).toHaveBeenCalledWith("初始推导：u = x^2");

    // Edit content -> debounced auto-save after 450ms
    vi.useFakeTimers();
    fireEvent.change(textarea, { target: { value: "设 u = x^2, du = 2x dx" } });
    expect(screen.getByTestId("review-scratchpad-status")).toHaveTextContent("保存中…");
    expect(spies.writeReviewScratch).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(460);
    });
    expect(spies.writeReviewScratch).toHaveBeenCalledWith("设 u = x^2, du = 2x dx");
    expect(screen.getByTestId("review-scratchpad-status")).toHaveTextContent("已保存");

    // Clear draft -> empties content, persists "", exposes inline 撤销清空
    fireEvent.click(screen.getByRole("button", { name: "清空" }));
    expect(textarea.value).toBe("");
    await act(async () => {
      await Promise.resolve();
    });
    expect(spies.writeReviewScratch).toHaveBeenLastCalledWith("");

    const undoClearBtn = screen.getByRole("button", { name: /撤销清空/ });
    expect(undoClearBtn).toBeInTheDocument();

    // Clicking 撤销清空 restores previous text and saves it back
    fireEvent.click(undoClearBtn);
    expect(textarea.value).toBe("设 u = x^2, du = 2x dx");
    await act(async () => {
      await Promise.resolve();
    });
    expect(spies.writeReviewScratch).toHaveBeenLastCalledWith("设 u = x^2, du = 2x dx");
    expect(screen.queryByRole("button", { name: /撤销清空/ })).not.toBeInTheDocument();
  });

  it("5. bridges '记为卡住 · 明日独立重试' with card context + live scratchpad draft and calls createLearningAttempt", async () => {
    const { backend, spies } = createReviewBackend({
      cardsByDeck: { __all__: [MATH_CARD] },
      initialScratch: "",
    });
    const onStuckRecorded = vi.fn();

    render(<FlashcardReviewView backend={backend} onStuckRecorded={onStuckRecorded} />);

    await waitFor(() => {
      expect(screen.getByTestId("review-card-front")).toHaveTextContent("计算定积分");
    });

    // Write derivation in right-side ReviewScratchpad before revealing
    const scratchTextarea = screen.getByRole("textbox", { name: "复习草稿" });
    await waitFor(() => {
      expect(scratchTextarea).not.toHaveAttribute("readonly");
    });
    fireEvent.change(scratchTextarea, { target: { value: "换元后忘记改上下限，算出 e^x" } });

    // Flip card and open stuck capture drawer
    fireEvent.click(screen.getByTestId("review-reveal-btn"));
    fireEvent.click(screen.getByRole("button", { name: /记为卡住 · 明日独立重试/ }));

    expect(screen.getByTestId("stuck-capture-drawer")).toBeInTheDocument();
    const promptInput = screen.getByLabelText("题干 / 提问") as HTMLInputElement;
    const stepInput = screen.getByLabelText("卡在哪一步（可选）") as HTMLInputElement;
    const attemptTextarea = screen.getByLabelText(
      "我的原始尝试（已自动带入右侧草稿）",
    ) as HTMLTextAreaElement;

    expect(promptInput.value).toBe(MATH_CARD.front);
    expect(attemptTextarea.value).toBe("换元后忘记改上下限，算出 e^x");

    fireEvent.change(stepInput, { target: { value: "忘记同步换积分上下限" } });
    fireEvent.click(screen.getByRole("button", { name: "保存并安排明日独立重试" }));

    await waitFor(() => {
      expect(spies.createLearningAttempt).toHaveBeenCalledWith({
        sourcePath: MATH_CARD.notePath,
        cardId: MATH_CARD.id,
        knowledgePaths: MATH_CARD.knowledgeLinks,
        problemPrompt: MATH_CARD.front,
        stuckStep: "忘记同步换积分上下限",
        sourceLine: MATH_CARD.startLine,
        originalAttempt: "换元后忘记改上下限，算出 e^x",
      });
    });

    expect(onStuckRecorded).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("stuck-capture-drawer")).not.toBeInTheDocument();
  });

  it("6. Cram mode toggle re-queues Again cards later in session without mutating FSRS schedule", async () => {
    const { backend, spies } = createReviewBackend({
      cardsByDeck: { __all__: [HARMONY_CARD, MATH_CARD] },
    });

    render(<FlashcardReviewView backend={backend} />);
    await waitFor(() => {
      expect(screen.getByTestId("review-card-front")).toHaveTextContent("@State");
    });

    // Enable Cram mode
    fireEvent.click(screen.getByRole("checkbox", { name: "临时突击模式" }));
    await waitFor(() => {
      expect(spies.getReviewQueue).toHaveBeenLastCalledWith(null, true);
    });
    expect(screen.getByTestId("flashcard-review-view")).toHaveAttribute("data-cram", "true");

    // Flip first card & rate Again -> re-queued without calling rateFlashcard
    fireEvent.keyDown(window, { key: " ", code: "Space" });
    fireEvent.keyDown(window, { key: "1" });

    expect(spies.rateFlashcard).not.toHaveBeenCalled();
    expect(screen.getByTestId("review-notice")).toHaveTextContent(
      "突击模式：已重新排入本轮复习队列",
    );

    // Second card is now active
    expect(screen.getByTestId("review-card-front")).toHaveTextContent("计算定积分");

    // Flip second card & rate Good -> removed from cram queue, first card returns!
    fireEvent.keyDown(window, { key: " ", code: "Space" });
    fireEvent.keyDown(window, { key: "2" });

    expect(spies.rateFlashcard).not.toHaveBeenCalled();
    expect(screen.getByTestId("review-card-front")).toHaveTextContent("@State");
  });

  it("7. renders audio embed replay button and safely auto-plays for phonetic cards (![[assets/phonetic/phonetic-1.mp3]])", async () => {
    const playSpy = vi
      .spyOn(HTMLMediaElement.prototype, "play")
      .mockImplementation(() => Promise.reject(new Error("Autoplay blocked")));

    const { backend, spies } = createReviewBackend({
      cardsByDeck: {
        __all__: [PHONETIC_CARD],
        "#flashcards/英语音标": [PHONETIC_CARD],
      },
    });

    render(<FlashcardReviewView backend={backend} initialDeckPath="#flashcards/英语音标" />);

    await waitFor(() => {
      expect(screen.getByTestId("review-card-front")).toHaveTextContent("/i:/");
    });

    await waitFor(() => {
      expect(spies.resolveAssetUrl).toHaveBeenCalledWith(
        "assets/phonetic/phonetic-1.mp3",
        "check/英语音标双向复习卡.md",
      );
    });

    // Audio is on the back -> not played before flip
    expect(playSpy).not.toHaveBeenCalled();

    // Flip card -> reveals answer, renders replay button, and safely attempts autoplay
    fireEvent.keyDown(window, { key: " ", code: "Space" });

    const replayBtn = await screen.findByRole("button", { name: /播放音频 phonetic-1\.mp3/ });
    expect(replayBtn).toBeInTheDocument();
    expect(screen.getByTestId("review-audio-bar-back")).toBeInTheDocument();

    await waitFor(() => {
      expect(playSpy).toHaveBeenCalledTimes(1);
    });

    // Clicking replay button triggers playback again
    fireEvent.click(replayBtn);
    expect(playSpy).toHaveBeenCalledTimes(2);

    // Pressing "r" shortcut replays audio
    fireEvent.keyDown(window, { key: "r" });
    expect(playSpy).toHaveBeenCalledTimes(3);
  });

  it("8. ReviewScratchpad enforces read-error latch (never overwrites), retries cleanly, and flushes immediately on blur", async () => {
    const { backend, spies } = createReviewBackend();
    spies.readReviewScratch
      .mockRejectedValueOnce(new Error("EACCES"))
      .mockResolvedValueOnce("已恢复草稿");

    render(<ReviewScratchpad backend={backend} />);

    await waitFor(() => {
      expect(screen.getByTestId("review-scratchpad-status")).toHaveTextContent("读取失败");
    });
    expect(screen.getByRole("alert")).toHaveTextContent("EACCES");
    expect(spies.writeReviewScratch).not.toHaveBeenCalled();

    // Retry recovers content
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    const textarea = await screen.findByRole("textbox", { name: "复习草稿" });
    await waitFor(() => {
      expect((textarea as HTMLTextAreaElement).value).toBe("已恢复草稿");
      expect(screen.getByTestId("review-scratchpad-status")).toHaveTextContent("已保存");
    });

    // Edit + immediate blur flushes without waiting for debounce
    fireEvent.change(textarea, { target: { value: "失焦立即保存" } });
    fireEvent.blur(textarea);
    await waitFor(() => {
      expect(spies.writeReviewScratch).toHaveBeenCalledWith("失焦立即保存");
      expect(screen.getByTestId("review-scratchpad-status")).toHaveTextContent("已保存");
    });
  });

  it("9. normalizes flat MemoryBackendAdapter decks into nested tree and toggles scratchpad rail", async () => {
    const memoryBackend = new MemoryBackendAdapter({
      "check/鸿蒙.md":
        "#flashcards/移动终端开发/01-初识鸿蒙\n\n## 基础\n\n什么是 ArkTS？::鸿蒙主力声明式开发语言\n",
      "check/音标.md":
        "#flashcards/英语音标\n\n## 元音\n\n/i:/::![[assets/phonetic/phonetic-1.mp3]]长元音\n",
    });

    render(<FlashcardReviewView backend={memoryBackend} />);

    await waitFor(() => {
      expect(screen.getByText("移动终端开发")).toBeInTheDocument();
      expect(screen.getByText("01-初识鸿蒙")).toBeInTheDocument();
      expect(screen.getByText("英语音标")).toBeInTheDocument();
    });

    // Scratchpad is open by default and toggles cleanly via 草稿纸 button
    expect(screen.getByTestId("review-scratchpad")).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByTestId("review-scratchpad-status")).toHaveTextContent("已保存");
    });
    fireEvent.click(screen.getByRole("button", { name: /草稿纸/ }));
    expect(screen.queryByTestId("review-scratchpad")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /草稿纸/ }));
    expect(screen.getByTestId("review-scratchpad")).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByTestId("review-scratchpad-status")).toHaveTextContent("已保存");
    });
  });

  it("10. emits privacy-safe v2 review_session_started and review_session_ended with flip timing, status/type breakdowns, undo, and stuck counts", async () => {
    clearTrajectoryForTest();
    let nowMs = 1_000;
    vi.spyOn(performance, "now").mockImplementation(() => nowMs);

    const reversedLearningCard: ParsedFlashcard = {
      ...HARMONY_CARD,
      id: "check/反转卡.md::^sr-rev::0",
      notePath: "check/反转卡.md",
      cardType: "single-reversed",
      status: "learning",
      front: "SECRET_REVERSED_FRONT",
      back: "SECRET_REVERSED_BACK",
    };
    const clozeNewCard: ParsedFlashcard = {
      ...PHONETIC_CARD,
      id: "check/填空卡.md::^sr-cloze::0",
      notePath: "check/填空卡.md",
      cardType: "cloze",
      status: "new",
      audioEmbeds: [],
      front: "SECRET_CLOZE_FRONT",
      back: "SECRET_CLOZE_BACK",
    };

    const { backend } = createReviewBackend({
      cardsByDeck: {
        __all__: [HARMONY_CARD, reversedLearningCard, clozeNewCard],
      },
    });

    render(<FlashcardReviewView backend={backend} isDemoMode />);

    await waitFor(() => {
      expect(screen.getByTestId("review-card-front")).toHaveTextContent("@State");
    });

    // Card 1 (due + single): think 2000ms -> flip -> record stuck -> rate Good
    nowMs += 2_000;
    fireEvent.click(screen.getByTestId("review-reveal-btn"));
    fireEvent.click(screen.getByRole("button", { name: /记为卡住 · 明日独立重试/ }));
    fireEvent.change(screen.getByLabelText("卡在哪一步（可选）"), {
      target: { value: "SECRET_STUCK_NOTE" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存并安排明日独立重试" }));
    await waitFor(() => {
      expect(screen.queryByTestId("stuck-capture-drawer")).not.toBeInTheDocument();
    });
    fireEvent.keyDown(window, { key: "2" });

    // Card 2 (learning + single-reversed): think 4000ms -> flip -> rate Good -> Undo -> think 600_000ms (>5min idle excluded) -> flip -> rate Good
    await waitFor(() => {
      expect(screen.getByTestId("review-card-front")).toHaveTextContent("SECRET_REVERSED_FRONT");
    });
    nowMs += 4_000;
    fireEvent.click(screen.getByTestId("review-reveal-btn"));
    fireEvent.keyDown(window, { key: "2" });

    await waitFor(() => {
      expect(screen.getByTestId("review-card-front")).toHaveTextContent("SECRET_CLOZE_FRONT");
    });
    fireEvent.click(screen.getByRole("button", { name: /撤销上一次评分/ }));
    await waitFor(() => {
      expect(screen.getByTestId("review-card-front")).toHaveTextContent("SECRET_REVERSED_FRONT");
    });
    // Idle > 5 minutes should be excluded from avg_flip_ms
    nowMs += 600_000;
    fireEvent.click(screen.getByTestId("review-reveal-btn"));
    fireEvent.keyDown(window, { key: "2" });

    // Card 3 (new + cloze): think 6000ms -> flip -> rate Good (completes session)
    await waitFor(() => {
      expect(screen.getByTestId("review-card-front")).toHaveTextContent("SECRET_CLOZE_FRONT");
    });
    nowMs += 6_000;
    fireEvent.click(screen.getByTestId("review-reveal-btn"));
    fireEvent.keyDown(window, { key: "2" });

    await waitFor(() => {
      expect(screen.getByTestId("review-empty")).toBeInTheDocument();
    });

    const events = getRecentTrajectory();
    const started = events.find((e) => e.event === "review_session_started");
    const ended = events.find((e) => e.event === "review_session_ended");

    expect(started?.properties).toMatchObject({
      has_deck_filter: false,
      cram: false,
      queue_size: 3,
      queue_size_bucket: "1-5",
      is_demo_mode: true,
    });

    // Flip samples recorded: 2000ms, 4000ms, 6000ms (600_000ms idle spike excluded) => avg = 4000ms
    expect(ended?.properties).toMatchObject({
      reason: "completed",
      completed: true,
      cram: false,
      cards_rated: 4,
      again_count: 0,
      undo_count: 1,
      stuck_count: 1,
      deck_switched_count: 0,
      avg_flip_ms: 4000,
      due_rated: 1,
      learning_rated: 2,
      new_rated: 1,
      basic_rated: 1,
      reversed_rated: 2,
      cloze_rated: 1,
    });

    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain("SECRET_REVERSED_FRONT");
    expect(serialized).not.toContain("SECRET_REVERSED_BACK");
    expect(serialized).not.toContain("SECRET_CLOZE_FRONT");
    expect(serialized).not.toContain("SECRET_STUCK_NOTE");
    expect(serialized).not.toContain("check/");
    expect(serialized).not.toContain("#flashcards");
  });

  it("11. distinguishes deck_switched vs closed session flush reasons, null avg_flip_ms when unflipped, again re-flip, and review_rate_failed", async () => {
    clearTrajectoryForTest();
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    let nowMs = 10_000;
    vi.spyOn(performance, "now").mockImplementation(() => nowMs);

    const { backend, spies } = createReviewBackend();
    spies.rateFlashcard.mockRejectedValueOnce(new Error("network failed to fetch"));

    const { unmount } = render(<FlashcardReviewView backend={backend} />);

    await waitFor(() => {
      expect(screen.getByTestId("review-card-front")).toHaveTextContent("@State");
    });

    // Switch deck before flipping any card -> flushes session 1 as deck_switched with avg_flip_ms: null
    fireEvent.click(screen.getByRole("button", { name: /英语音标/ }));
    await waitFor(() => {
      expect(screen.getByTestId("review-card-front")).toHaveTextContent("/i:/");
    });

    // Flip and trigger a failed rating -> review_rate_failed
    nowMs += 1_500;
    fireEvent.click(screen.getByTestId("review-reveal-btn"));
    fireEvent.keyDown(window, { key: "2" });
    await waitFor(() => {
      expect(screen.getByTestId("review-notice")).toHaveTextContent("评分失败");
    });

    // Rate Again on single-card queue -> re-queues same card & resets flipped timer
    fireEvent.keyDown(window, { key: "1" });
    await waitFor(() => {
      expect(screen.getByTestId("review-notice")).toHaveTextContent("已重新排入本轮学习队列");
    });

    // Second turn on the same card id after flipped reset -> 2500ms flip sample
    nowMs += 2_500;
    fireEvent.click(screen.getByTestId("review-reveal-btn"));

    // Unmount without completing -> flushes session 2 as closed
    unmount();

    const events = getRecentTrajectory();
    const endedEvents = events.filter((e) => e.event === "review_session_ended");
    const rateFailed = events.find((e) => e.event === "review_rate_failed");

    expect(endedEvents).toHaveLength(2);
    expect(endedEvents[0].properties).toMatchObject({
      reason: "deck_switched",
      completed: false,
      deck_switched_count: 1,
      avg_flip_ms: null,
      cards_rated: 0,
    });
    expect(endedEvents[1].properties).toMatchObject({
      reason: "closed",
      completed: false,
      deck_switched_count: 0,
      cards_rated: 1,
      again_count: 1,
      avg_flip_ms: 2000,
    });
    expect(rateFailed?.properties).toMatchObject({
      error_kind: "network",
    });
  });
});
