import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearTrajectoryForTest, getRecentTrajectory } from "@/analytics";
import { MemoryBackendAdapter } from "@/contracts/ipc";
import type { SearchHit } from "@/contracts/types";
import { QuickOpenModal } from "./QuickOpenModal";

async function setup() {
  const backend = new MemoryBackendAdapter({
    "代数.md": "# 代数",
    "几何.md": "# 几何",
  });
  const vaultStats = await backend.getVaultStats();
  const onSelectPath = vi.fn();
  const props = { backend, vaultStats, onSelectPath, onDismiss: vi.fn() };
  const { rerender } = render(<QuickOpenModal {...props} open />);
  const input = screen.getByRole("combobox", { name: "搜索笔记" });
  return {
    backend,
    input,
    onSelectPath,
    type: (value: string) => fireEvent.change(input, { target: { value } }),
    enter: () => fireEvent.keyDown(input, { key: "Enter" }),
    setOpen: (open: boolean) => rerender(<QuickOpenModal {...props} open={open} />),
  };
}

async function runSearch() {
  await act(async () => {
    await vi.runOnlyPendingTimersAsync();
  });
}

describe("快速切换笔记", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    clearTrajectoryForTest();
  });

  it("改词后立即回车只打开本次匹配，跳过等待且不重复请求", async () => {
    const { backend, type, enter, onSelectPath } = await setup();
    type("代数");
    await runSearch();
    expect(screen.getByText("代数")).toBeVisible();

    const search = vi.spyOn(backend, "searchVault");
    type("几何");
    enter();
    expect(onSelectPath).not.toHaveBeenCalled();
    const previous = screen.getByRole("option", { name: /代数/ });
    expect(previous).toBeDisabled();
    fireEvent.click(previous);
    expect(search).toHaveBeenCalledOnce();
    await runSearch();
    expect(search).toHaveBeenCalledOnce();
    expect(onSelectPath.mock.calls).toEqual([["几何.md"]]);
    expect(getRecentTrajectory().map((entry) => entry.event)).toEqual([
      "search_ended",
      "note_action",
    ]);
    expect(getRecentTrajectory()[0].properties).toMatchObject({
      outcome: "opened",
      result_count_bucket: "1-5",
    });
  });

  it("中文输入法选词时，方向键和回车都留给输入法", async () => {
    const { input, enter, onSelectPath } = await setup();
    await runSearch();
    for (const key of ["ArrowDown", "Enter"]) {
      expect(fireEvent.keyDown(input, { key, isComposing: true })).toBe(true);
    }
    expect(fireEvent.keyDown(input, { key: "Enter", keyCode: 229 })).toBe(true);
    expect(onSelectPath).not.toHaveBeenCalled();
    enter();
    expect(onSelectPath).toHaveBeenCalledWith("代数.md");
  });

  it.each(["等待", "改词", "关闭再打开"])(
    "请求中连续回车后%s，只响应仍有效的选择",
    async (action) => {
      const { backend, type, enter, onSelectPath, setOpen } = await setup();
      const oldHits = await backend.searchVault({ text: "代数" });
      let resolve!: (hits: SearchHit[]) => void;
      const delayed = new Promise<SearchHit[]>((done) => {
        resolve = done;
      });
      const search = vi.spyOn(backend, "searchVault").mockReturnValueOnce(delayed);
      type("代数");
      await runSearch();
      enter();
      enter();
      expect(search).toHaveBeenCalledOnce();
      expect(onSelectPath).not.toHaveBeenCalled();
      if (action === "等待") {
        await act(async () => resolve(oldHits));
        expect(onSelectPath.mock.calls).toEqual([["代数.md"]]);
        return;
      }
      if (action === "改词") {
        type("几何");
      } else {
        setOpen(false);
        setOpen(true);
        expect(screen.getByRole("combobox")).toHaveValue("");
        expect(getRecentTrajectory().map((item) => item.properties.outcome)).toEqual(["dismissed"]);
      }
      await runSearch();
      await act(async () => resolve(oldHits));
      expect(screen.getByText("几何")).toBeVisible();
      expect(onSelectPath).not.toHaveBeenCalled();
    },
  );

  it("无匹配时保持输入，搜索失败可原词重试", async () => {
    const { backend, type, enter, onSelectPath, input } = await setup();
    type("无匹配");
    enter();
    expect(screen.queryByText("没有找到匹配结果")).toBeNull();
    await runSearch();
    expect(screen.getByText("没有找到匹配结果")).toBeVisible();
    expect(input).toHaveFocus();

    vi.spyOn(backend, "searchVault").mockRejectedValueOnce(new Error("offline"));
    type("几何");
    await runSearch();
    const retry = screen.getByRole("button", { name: "重试" });
    fireEvent.keyDown(input, { key: "Tab" });
    expect(retry).toHaveFocus();
    fireEvent.click(retry);
    await runSearch();
    expect(input).toHaveValue("几何");
    expect(input).toHaveFocus();
    expect(onSelectPath).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("几何"));
    expect(onSelectPath).toHaveBeenCalledWith("几何.md");
  });
});
