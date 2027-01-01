import type React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { HomeView } from "../HomeView";
import type { TimelineViewState } from "../TimelineAtlas";
import {
  BRANCH_ROW_PITCH,
  MAIN_TRACK_Y,
  NODE_WIDTH,
  computeDropTarget,
  computeTimelineLayout,
  formatMinute,
  minuteToX,
  type TimelineNode,
} from "../timelineLayout";
import { useTodayTodos } from "../useTodayTodos";
import type { Projects } from "../projects";

describe("timelineLayout", () => {
  it("resolves horizontal collisions on the main track and places branches underneath their parent", () => {
    const nodes: TimelineNode[] = [
      {
        id: "manual:a",
        ref: { kind: "manual", todoId: "a" },
        parentId: null,
        minuteOfDay: 9 * 60,
        branchOrder: 0,
      },
      {
        id: "manual:b",
        ref: { kind: "manual", todoId: "b" },
        parentId: null,
        minuteOfDay: 9 * 60 + 30,
        branchOrder: 0,
      },
      {
        id: "english-skill:reading",
        ref: { kind: "english-skill", skillKey: "reading" },
        parentId: "manual:a",
        minuteOfDay: 9 * 60,
        branchOrder: 0,
      },
      {
        id: "english-skill:listening",
        ref: { kind: "english-skill", skillKey: "listening" },
        parentId: "manual:a",
        minuteOfDay: 9 * 60,
        branchOrder: 1,
      },
    ];

    const layout = computeTimelineLayout(nodes);
    const posA = layout.nodeById.get("manual:a")!;
    const posB = layout.nodeById.get("manual:b")!;
    const posRead = layout.nodeById.get("english-skill:reading")!;
    const posListen = layout.nodeById.get("english-skill:listening")!;

    expect(posA.isBranch).toBe(false);
    expect(posB.x).toBeGreaterThanOrEqual(posA.x + NODE_WIDTH);
    expect(posRead.isBranch).toBe(true);
    expect(posRead.trackY).toBe(MAIN_TRACK_Y + BRANCH_ROW_PITCH);
    expect(posListen.trackY).toBe(MAIN_TRACK_Y + BRANCH_ROW_PITCH * 2);
    expect(layout.connectors.filter((c) => c.kind === "branch")).toHaveLength(2);
    expect(layout.connectors.filter((c) => c.kind === "main")).toHaveLength(1);
    const bottom = MAIN_TRACK_Y + BRANCH_ROW_PITCH * 4;
    const branchX = posA.x + 70;
    expect(computeDropTarget(branchX, bottom, layout, posRead.node.id, 1)).toMatchObject({
      mode: "branch",
      branchOrder: 1,
    });
    expect(computeDropTarget(branchX, bottom, layout, posB.node.id, 1)).toMatchObject({
      mode: "branch",
      branchOrder: 2,
    });
    expect(computeDropTarget(posB.x + 70, bottom, layout, posA.node.id, 1).mode).toBe("main");
  });

  it("detects main-track time slots and branch drops below an existing main node", () => {
    const nodes: TimelineNode[] = [
      {
        id: "english",
        ref: { kind: "english" },
        parentId: null,
        minuteOfDay: 10 * 60,
        branchOrder: 0,
      },
    ];
    const layout = computeTimelineLayout(nodes);
    const parent = layout.nodeById.get("english")!;

    const mainDrop = computeDropTarget(minuteToX(14 * 60 + 10), MAIN_TRACK_Y - 12, layout, null, 1);
    expect(mainDrop.mode).toBe("main");
    if (mainDrop.mode === "main") {
      expect(formatMinute(mainDrop.minuteOfDay)).toBe("14:00");
    }

    const branchDrop = computeDropTarget(
      parent.x + 70,
      MAIN_TRACK_Y + BRANCH_ROW_PITCH,
      layout,
      "english-skill:reading",
      1,
    );
    expect(branchDrop.mode).toBe("branch");
    if (branchDrop.mode === "branch") {
      expect(branchDrop.parentId).toBe("english");
      expect(branchDrop.branchOrder).toBe(0);
    }
  });
});

function HomeHarness({
  onStartPractice = vi.fn(),
  onOpenEnglish = vi.fn(),
  timelineViewRef,
}: {
  onStartPractice?: (subject?: string) => void;
  onOpenEnglish?: (skillKey?: string) => void;
  timelineViewRef?: React.RefObject<TimelineViewState | null>;
}) {
  const projects: Projects = {
    states: {
      english: {
        id: "english",
        url: "http://127.0.0.1:5173/",
        availability: { status: "available", message: "" },
        today: {
          message: "",
          data: {
            pending: 12,
            completed: 3,
            total: 15,
            percent: 20,
            reviewCount: 10,
            newCount: 5,
            overdue: 2,
            nextAction: "继续今日练习",
            skills: [
              { key: "reading", label: "阅读", count: 8 },
              { key: "listening", label: "听力", count: 4 },
            ],
          },
        },
      },
    },
    checking: false,
    refresh: vi.fn(async () => {}),
    recordManualRefresh: vi.fn(() => 1),
  };

  const practice = {
    source: "mock" as const,
    scopeId: 1,
    loading: false,
    error: null,
    subjects: [
      {
        subject: "数学",
        deckCount: 2,
        total: 10,
        attempted: 2,
        dueFsrs: 3,
        newFsrs: 2,
        mistakes: 1,
      },
      {
        subject: "计算机基础",
        deckCount: 1,
        total: 6,
        attempted: 1,
        dueFsrs: 2,
        newFsrs: 1,
        mistakes: 0,
      },
    ],
    switchSource: vi.fn(),
    reload: vi.fn(async () => {}),
  };

  const todos = useTodayTodos(practice, projects.states.english, true);

  return (
    <HomeView
      practice={practice}
      todos={todos}
      projects={projects}
      timelineViewRef={timelineViewRef}
      onStartPractice={onStartPractice}
      onOpenEnglish={onOpenEnglish}
    />
  );
}

describe("HomeView TimelineAtlas interaction", () => {
  it("stops requesting frames when a drag rests and resumes scrolling only at the edge", () => {
    vi.useFakeTimers();
    const frames = vi.spyOn(window, "requestAnimationFrame");
    render(<HomeHarness />);
    const viewport = screen.getByTestId("timeline-viewport");
    vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 900, 400));
    viewport.scrollLeft = 0;
    const chip = screen.getByRole("button", { name: /阅读/ });
    fireEvent.pointerDown(chip, { button: 0, pointerId: 1, clientX: 50, clientY: 450 });
    const move = (clientX: number) =>
      fireEvent.pointerMove(window, { pointerId: 1, clientX, clientY: 100 });
    const expectRest = () => {
      act(() => vi.advanceTimersByTime(2000));
      frames.mockClear();
      act(() => vi.advanceTimersByTime(1000));
      expect(frames).not.toHaveBeenCalled();
    };
    move(400);
    expectRest();
    move(890);
    act(() => vi.advanceTimersByTime(64));
    expect(viewport.scrollLeft).toBeGreaterThan(9);
    move(450);
    const left = viewport.scrollLeft;
    expectRest();
    expect(viewport.scrollLeft).toBe(left);
    // At the scroll limit the browser clamps writes, even with the pointer at the edge.
    Object.defineProperty(viewport, "scrollLeft", { get: () => left, set: () => {} });
    move(890);
    expectRest();
    fireEvent.pointerCancel(window, { pointerId: 1 });
  });

  it("pauses the time marker when hidden and updates immediately on return", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 0, 1, 12, 0));
    render(<HomeHarness />);
    const hidden = vi.spyOn(document, "hidden", "get");
    const viewport = screen.getByTestId("timeline-viewport");
    const now = () => viewport.querySelector(".mw-atlas-now line")?.getAttribute("x1");
    expect(now()).toBe(String(minuteToX(720)));
    act(() => vi.advanceTimersByTime(60_000));
    expect(now()).toBe(String(minuteToX(721)));
    hidden.mockReturnValue(true);
    fireEvent(document, new Event("visibilitychange"));
    act(() => vi.advanceTimersByTime(60_000));
    expect(now()).toBe(String(minuteToX(721)));
    hidden.mockReturnValue(false);
    fireEvent(document, new Event("visibilitychange"));
    expect(now()).toBe(String(minuteToX(722)));
  });

  it("drags a manual todo onto the main track, hangs an English skill as a branch, and syncs completion", () => {
    const onOpenEnglish = vi.fn();
    render(<HomeHarness onOpenEnglish={onOpenEnglish} />);

    // Mock viewport geometry so pointer drop coordinates map cleanly onto the timeline
    const viewport = screen.getByTestId("timeline-viewport");
    viewport.scrollLeft = 0;
    viewport.scrollTop = 0;
    vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue({
      left: 360,
      top: 48,
      right: 1260,
      bottom: 648,
      width: 900,
      height: 600,
      x: 360,
      y: 48,
      toJSON: () => ({}),
    });

    // Add a manual todo
    const input = screen.getByLabelText("添加今日待办");
    fireEvent.change(input, { target: { value: "整理线代笔记" } });
    fireEvent.submit(input.closest("form")!);

    const todoRow = screen.getByText("整理线代笔记").closest(".mw-todo-row") as HTMLElement;
    const targetMainX = 360 + minuteToX(8 * 60);
    const targetMainY = 48 + MAIN_TRACK_Y - 10;

    // Drag the manual todo into the timeline at 08:00
    fireEvent.pointerDown(todoRow, { button: 0, pointerId: 1, clientX: 120, clientY: 160 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: targetMainX, clientY: targetMainY });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: targetMainX, clientY: targetMainY });

    expect(screen.getByTestId("timeline-scheduled-count")).toHaveTextContent("1");
    expect(todoRow.querySelector(".mw-dock-time-chip")).toHaveTextContent("08:00");

    // Drag English "阅读" skill beneath the 08:00 main node to attach as a branch
    const readingChip = screen.getByRole("button", { name: /阅读/ });
    const branchDropX = 360 + minuteToX(8 * 60) + 60;
    const branchDropY = 48 + MAIN_TRACK_Y + BRANCH_ROW_PITCH;

    fireEvent.pointerDown(readingChip, { button: 0, pointerId: 2, clientX: 100, clientY: 400 });
    fireEvent.pointerMove(window, { pointerId: 2, clientX: branchDropX, clientY: branchDropY });
    fireEvent.pointerUp(window, { pointerId: 2, clientX: branchDropX, clientY: branchDropY });

    expect(screen.getByTestId("timeline-scheduled-count")).toHaveTextContent("2");
    const branchNode = screen.getByTestId("timeline-node-english-skill:reading");
    expect(branchNode).toHaveClass("is-branch");

    // Toggle completion directly on the timeline node and verify dock checkbox syncs
    fireEvent.click(screen.getByRole("button", { name: "时间轴切换「整理线代笔记」完成状态" }));
    expect(screen.getByRole("checkbox", { name: "切换待办「整理线代笔记」状态" })).toBeChecked();

    // Remove the branch node from timeline without losing the dock button
    fireEvent.click(screen.getByRole("button", { name: "从时间轴移出「英语 · 阅读」" }));
    expect(screen.getByTestId("timeline-scheduled-count")).toHaveTextContent("1");
    expect(screen.queryByTestId("timeline-node-english-skill:reading")).not.toBeInTheDocument();

    // Clicking the skill chip normally (no drag) still opens English skill practice
    fireEvent.click(readingChip);
    expect(onOpenEnglish).toHaveBeenCalledWith("reading");
  });

  it("supports quick scheduling via pin button and persists layout across remounts", () => {
    const { unmount } = render(<HomeHarness />);
    const practiceSection = screen.getByTestId("practice-todo-section");
    const mathRow = practiceSection.querySelector(".mw-todo-row") as HTMLElement;
    fireEvent.click(mathRow.querySelector(".mw-dock-pin-btn") as HTMLButtonElement);
    expect(screen.getByTestId("timeline-node-subject:mock:数学")).toBeInTheDocument();

    unmount();
    render(<HomeHarness />);
    expect(screen.getByTestId("timeline-node-subject:mock:数学")).toBeInTheDocument();
  });

  it("anchors Ctrl+wheel zoom under the pointer and restores scroll/zoom across remounts", () => {
    const viewStateRef = { current: null as TimelineViewState | null };

    const { unmount } = render(<HomeHarness timelineViewRef={viewStateRef} />);
    const viewport = screen.getByTestId("timeline-viewport") as HTMLDivElement;
    viewport.scrollLeft = 200;
    viewport.scrollTop = 0;
    vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue({
      left: 100,
      top: 50,
      right: 1000,
      bottom: 450,
      width: 900,
      height: 400,
      x: 100,
      y: 50,
      toJSON: () => ({}),
    });

    // Ctrl+wheel zoom in anchored at offsetX=300 (clientX=400) -> worldX = (200 + 300) / 1 = 500
    const wheelEvent = new WheelEvent("wheel", {
      deltaY: -100,
      ctrlKey: true,
      clientX: 400,
      clientY: 150,
      cancelable: true,
    });
    act(() => {
      viewport.dispatchEvent(wheelEvent);
    });
    expect(wheelEvent.defaultPrevented).toBe(true);
    const slider = screen.getByRole("slider", { name: "缩放比例" }) as HTMLInputElement;
    const nextZoom = Number(slider.value);
    expect(nextZoom).toBeGreaterThan(1);
    // Anchored scrollLeft should keep worldX=500 under offsetX=300
    expect(viewport.scrollLeft).toBeCloseTo(500 * nextZoom - 300, 1);
    expect(viewStateRef.current?.zoom).toBe(nextZoom);

    // Remount restores saved zoom and scroll offset
    unmount();
    render(<HomeHarness timelineViewRef={viewStateRef} />);
    const restoredSlider = screen.getByRole("slider", { name: "缩放比例" }) as HTMLInputElement;
    expect(Number(restoredSlider.value)).toBe(nextZoom);
    const restoredViewport = screen.getByTestId("timeline-viewport") as HTMLDivElement;
    expect(restoredViewport.scrollLeft).toBeCloseTo(500 * nextZoom - 300, 1);
  });

  it("ignores DOMException thrown by setPointerCapture or releasePointerCapture during background pan", () => {
    render(<HomeHarness />);
    const viewport = screen.getByTestId("timeline-viewport") as HTMLDivElement;
    viewport.setPointerCapture = vi.fn(() => {
      throw new DOMException("No active pointer", "NotFoundError");
    });
    viewport.releasePointerCapture = vi.fn(() => {
      throw new DOMException("Pointer not captured", "NotFoundError");
    });

    expect(() => {
      fireEvent.pointerDown(viewport, { button: 0, pointerId: 9, clientX: 200, clientY: 120 });
      fireEvent.pointerMove(viewport, { pointerId: 9, clientX: 140, clientY: 120 });
      fireEvent.pointerUp(viewport, { pointerId: 9, clientX: 140, clientY: 120 });
    }).not.toThrow();
    expect(viewport.setPointerCapture).toHaveBeenCalledWith(9);
    expect(viewport.releasePointerCapture).toHaveBeenCalledWith(9);
  });
});
