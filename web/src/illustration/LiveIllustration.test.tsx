import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { LiveIllustration } from "./LiveIllustration";
import { IllustrationPage } from "./IllustrationPage";

const frames = [
  {
    label: "阻塞",
    caption: "等待资源",
    marks: [{ kind: "rect", x: 5, y: 8, width: 80, height: 32, fill: true }],
  },
  {
    label: "就绪",
    caption: "等待调度",
    marks: [{ kind: "text", x: 12, y: 16, text: "进程 A", color: "blue" }],
  },
];
const diagram = {
  title: "进程转换",
  base: [
    { kind: "ellipse", x: 10, y: 10, rx: 4, ry: 5 },
    {
      kind: "line",
      points: [
        { x: 0, y: 0 },
        { x: 5, y: 5 },
      ],
      dashed: true,
      arrow: true,
    },
  ],
  frames,
};

function mockStreams() {
  const streams: Stream[] = [];
  class Stream {
    close = vi.fn();
    onmessage?: (event: { data: string }) => void;
    constructor(public url: string) {
      streams.push(this);
    }
    send(revision: string | null, data: unknown = diagram) {
      act(() => this.onmessage?.({ data: JSON.stringify({ revision, diagram: data }) }));
    }
  }
  vi.stubGlobal("EventSource", Stream);
  return streams;
}
test("收起和切换只影响本地，页面隐藏时断开，重连同一版保留步骤，换题清空", () => {
  const streams = mockStreams();
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const view = render(<LiveIllustration />);
  expect(view.container).toBeEmptyDOMElement();
  streams[0].send("one");
  fireEvent.click(screen.getByRole("button", { name: "就绪" }));
  expect(screen.getByText("等待调度")).toBeVisible();
  hidden.mockReturnValue(true);
  fireEvent(document, new Event("visibilitychange"));
  expect(streams[0].close).toHaveBeenCalled();
  hidden.mockReturnValue(false);
  fireEvent(document, new Event("visibilitychange"));
  streams[1].send("one");
  expect(screen.getByText("等待调度")).toBeVisible();
  view.rerender(<LiveIllustration question={{ source: "mock", questionId: "a&b" }} />);
  expect(streams[1].close).toHaveBeenCalled();
  expect(streams[2].url).toBe("/api/practice/illustration?source=mock&questionId=a%26b");
  expect(view.container).toBeEmptyDOMElement();
  streams[2].send("two");
  expect(screen.getByText("等待资源")).toBeVisible();
  streams[2].send(null, null);
  expect(view.container).toBeEmptyDOMElement();
  view.unmount();
  expect(streams[2].close).toHaveBeenCalled();
});

test("滑块与前后按钮同步，内容更新后回到起点", () => {
  const streams = mockStreams();
  render(<LiveIllustration />);
  streams[0].send("one", { ...diagram, slider: "状态" });
  const slider = screen.getByRole("slider");
  const previous = screen.getByRole("button", { name: "上一步" });
  const next = screen.getByRole("button", { name: "下一步" });
  expect(previous).toBeDisabled();
  fireEvent.click(next);
  expect(next).toBeDisabled();
  expect(slider).toHaveAttribute("aria-valuetext", "就绪");
  fireEvent.click(previous);
  fireEvent.change(slider, { target: { value: "1" } });
  expect(screen.getByText("进程 A")).toBeInTheDocument();
  streams[0].send("two", { ...diagram, slider: "状态" });
  expect(screen.getByRole("slider")).toHaveValue("0");
});

test("异常 SSE 载荷、空帧、退化折线与非数字滑块事件不会触发渲染崩溃", () => {
  const streams = mockStreams();
  render(<LiveIllustration />);
  streams[0].send("valid", {
    ...diagram,
    slider: "状态",
    base: [{ kind: "line", points: [{ x: 0, y: 0 }], arrow: true }],
  });
  expect(screen.getByText("等待资源")).toBeVisible();

  // Malformed JSON and invalid empty-frames payloads are safely ignored.
  act(() => {
    streams[0].onmessage?.({ data: "{bad-json" });
    streams[0].onmessage?.({
      data: JSON.stringify({ revision: "empty", diagram: { title: "空", frames: [] } }),
    });
  });
  expect(screen.getByText("等待资源")).toBeVisible();

  // Non-numeric range change does not corrupt frame index to NaN.
  const slider = screen.getByRole("slider");
  fireEvent.change(slider, { target: { value: "not-a-number" } });
  expect(screen.getByText("等待资源")).toBeVisible();
});

test("临时图解页订阅指定 pageId，区分暂无图解与已撤下，支持关闭回调", () => {
  const streams = mockStreams();
  const onClose = vi.fn();
  render(<IllustrationPage pageId="linear-eigen" onClose={onClose} />);
  expect(streams[0].url).toBe("/api/practice/illustration?pageId=linear-eigen");
  expect(screen.getByText("linear-eigen")).toBeVisible();
  streams[0].send(null, null);
  expect(screen.getByText("暂无图解")).toBeVisible();
  streams[0].send("r1", { ...diagram, slider: "状态" });
  expect(screen.getByText("进程转换")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "下一步" }));
  expect(screen.getByText("等待调度")).toBeVisible();
  streams[0].send(null, null);
  expect(screen.getByText("图解已撤下")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "关闭图解" }));
  expect(onClose).toHaveBeenCalledTimes(1);
});

test("SSE 推送 parametric 与 graph 新型图解时按需加载 ParametricCanvas 渲染", async () => {
  const streams = mockStreams();
  render(<LiveIllustration />);
  streams[0].send("p1", {
    mode: "parametric",
    title: "实时参数曲线",
    params: [{ name: "a", label: "斜率 a", min: -2, max: 2, step: 0.5, initial: 1 }],
    plots: [{ fn: "a * x", color: "blue" }],
  });
  expect(await screen.findByText("实时参数曲线")).toBeVisible();
  expect(screen.getByRole("slider", { name: "斜率 a" })).toBeVisible();

  streams[0].send("g1", {
    mode: "graph",
    title: "状态流转",
    graph: {
      nodes: [
        { id: "n1", label: "起点" },
        { id: "n2", label: "终点" },
      ],
      edges: [{ from: "n1", to: "n2" }],
    },
  });
  expect(await screen.findByText("状态流转")).toBeVisible();
  expect(screen.getByTestId("graph-svg")).toBeVisible();
});
