import { it, expect, vi } from "vitest";
import { EditorFiles } from "../files";

function file(name: string) {
  const data = { name, lastModified: 2, text: async () => "文件正文" };
  const writer = { write: vi.fn(), close: vi.fn() };
  const handle = { name, getFile: async () => data, createWritable: vi.fn(async () => writer) };
  return { handle, writer, data };
}

it("原文件在外部被修改时只允许另存，切换文件后不复用旧权限", async () => {
  const original = file("阅读.md"),
    copy = file("副本.md");
  vi.stubGlobal(
    "showOpenFilePicker",
    vi.fn(async () => [original.handle]),
  );
  const pick = vi.fn(async () => copy.handle);
  vi.stubGlobal("showSaveFilePicker", pick);
  const files = new EditorFiles();
  expect(files.canAutoSave).toBe(false);
  expect(await files.open()).toEqual({ name: "阅读.md", content: "文件正文" });
  expect(files.canAutoSave).toBe(true);
  await files.save("阅读.md", "第一次", false);
  expect(original.writer.write).toHaveBeenCalledWith("第一次");
  original.data.lastModified++;
  await expect(files.save("阅读.md", "第二次", false)).rejects.toThrow("外部修改");
  expect(original.writer.write).toHaveBeenCalledOnce();
  expect(await files.save("阅读.md", "第二次", true)).toBe("副本.md");
  expect(copy.writer.write).toHaveBeenCalledWith("第二次");
  expect(copy.writer.close).toHaveBeenCalledOnce();
  await files.clear();
  expect(files.canAutoSave).toBe(false);
  await files.save("未命名.md", "第三次", false);
  expect(pick).toHaveBeenCalledTimes(2);
});

it("不支持文件句柄时可读取选中文件和下载副本", async () => {
  vi.stubGlobal("showOpenFilePicker", undefined);
  vi.stubGlobal("showSaveFilePicker", undefined);
  const files = new EditorFiles();
  vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(function (
    this: HTMLInputElement,
  ) {
    Object.defineProperty(this, "files", { value: [file("文稿.md").data] });
    this.dispatchEvent(new Event("change"));
  });
  expect(await files.open()).toEqual({ name: "文稿.md", content: "文件正文" });
  expect(files.canAutoSave).toBe(false);
  vi.useFakeTimers();
  const revokeObjectURL = vi.fn();
  vi.stubGlobal("URL", { createObjectURL: () => "blob:doc", revokeObjectURL });
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  expect(await files.save("文稿.md", "编辑", false)).toBe("文稿.md");
  expect(click).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(1001);
  expect(revokeObjectURL).toHaveBeenCalledWith("blob:doc");
});

it("原生宿主在打开或保存文件后启用自动保存，新建时关闭", async () => {
  const postMessage = vi.fn(async ({ action }: { action: string }) => {
    if (action === "openFile") return { name: "笔记.md", content: "内容" };
    if (action === "saveAs") return "另存.md";
    return null;
  });
  const files = new EditorFiles({ postMessage });
  expect(files.canAutoSave).toBe(false);
  await files.open("openFile");
  expect(files.canAutoSave).toBe(true);
  await files.clear();
  expect(files.canAutoSave).toBe(false);
  await files.save("未命名.md", "新内容", true);
  expect(files.canAutoSave).toBe(true);
});

it("打开并编辑带 BOM 的 CRLF 文件后保留编码和换行，另存不能覆盖原件", async () => {
  const original = file("讲义.md");
  const bytes = new TextEncoder().encode("\uFEFF# 标题\r\n\r\n正文\r\n");
  Object.assign(original.data, { arrayBuffer: async () => bytes.buffer });
  vi.stubGlobal("showOpenFilePicker", async () => [original.handle]);
  vi.stubGlobal("showSaveFilePicker", async () => original.handle);
  const files = new EditorFiles();
  const opened = await files.open();
  expect(opened?.content).toBe("# 标题\n\n正文\n");
  await expect(files.save("讲义.md", "本地内容", true)).rejects.toThrow("其他文件");
  await files.save("讲义.md", opened!.content + "新增", false);
  expect(original.writer.write).toHaveBeenCalledWith("\uFEFF# 标题\r\n\r\n正文\r\n新增");
  expect(original.writer.write).toHaveBeenCalledTimes(1);
});
