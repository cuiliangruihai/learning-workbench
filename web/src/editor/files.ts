export interface OpenedFile {
  name: string;
  content: string;
}
type FilePicker = Window & {
  showOpenFilePicker?: (options: object) => Promise<FileSystemFileHandle[]>;
  showSaveFilePicker?: (options: object) => Promise<FileSystemFileHandle>;
};

export interface NativeEditor {
  postMessage(
    message:
      | { action: "open" | "openFile" | "new" | "dock" | "undock" | "ready" }
      | { action: "dirty"; dirty: boolean }
      | { action: "save" | "saveAs"; content: string },
  ): Promise<unknown>;
}

export function nativeEditor(): NativeEditor | undefined {
  if (location.protocol !== "markdown:" || location.hostname !== "app") return;
  return (window as Window & { webkit?: { messageHandlers?: { markdown?: NativeEditor } } }).webkit
    ?.messageHandlers?.markdown;
}

const types = [{ description: "Markdown", accept: { "text/markdown": [".md", ".markdown"] } }];
const picker = window as FilePicker;

async function pickFile() {
  return new Promise<File | null>((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".md,.markdown";
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.oncancel = () => resolve(null);
    input.click();
  });
}

// A file capability belongs to one tool instance. The native host never accepts
// paths from the web view. Cancellation leaves the previous handle intact.
export class EditorFiles {
  private handle?: FileSystemFileHandle;
  private lastModified?: number;
  private bom = "";
  private crlf = false;

  private opened(name: string, raw: string) {
    this.bom = raw.startsWith("\uFEFF") ? "\uFEFF" : "";
    this.crlf = raw.includes("\r\n") && !/(^|[^\r])\n/.test(raw);
    const text = raw.slice(this.bom.length);
    return { name, content: this.crlf ? text.replaceAll("\r\n", "\n") : text };
  }

  private hasNativeFile = false;
  constructor(readonly native = nativeEditor()) {}

  get canAutoSave(): boolean {
    return this.native ? this.hasNativeFile : Boolean(this.handle);
  }

  async open(action: "open" | "openFile" = "open"): Promise<OpenedFile | null> {
    if (this.native) {
      const opened = (await this.native.postMessage({ action })) as OpenedFile | null;
      if (!opened) return null;
      this.hasNativeFile = true;
      return this.opened(opened.name, opened.content);
    }
    const handle = picker.showOpenFilePicker
      ? (await picker.showOpenFilePicker({ types }))[0]
      : undefined;
    const file = handle ? await handle.getFile() : await pickFile();
    if (!file) return null;
    // File.text strips a UTF-8 BOM and silently replaces malformed bytes.
    const bytes = file.arrayBuffer ? await file.arrayBuffer() : null;
    let content: string;
    try {
      content = bytes
        ? new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes)
        : await file.text();
    } catch {
      throw new Error("无法打开文件：仅支持 UTF-8 编码的 Markdown 文件，选择其他文件重试。");
    }
    this.handle = handle;
    this.lastModified = file.lastModified;
    return this.opened(file.name, content);
  }

  async clear() {
    await this.native?.postMessage({ action: "new" });
    this.handle = undefined;
    this.lastModified = undefined;
    this.bom = "";
    this.crlf = false;
    this.hasNativeFile = false;
  }

  async save(name: string, content: string, saveAs: boolean): Promise<string | null> {
    content = this.bom + (this.crlf ? content.replace(/\r?\n/g, "\r\n") : content);
    if (this.native) {
      const saved = (await this.native.postMessage({
        action: saveAs ? "saveAs" : "save",
        content,
      })) as string | null;
      if (saved) this.hasNativeFile = true;
      return saved;
    }
    let handle = saveAs ? undefined : this.handle;
    if (!handle && !picker.showSaveFilePicker) {
      const link = document.createElement("a");
      link.download = name;
      link.href = URL.createObjectURL(new Blob([content], { type: "text/markdown;charset=utf-8" }));
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      return name;
    }
    if (handle && (await handle.getFile()).lastModified !== this.lastModified)
      throw new Error("文件已在外部修改，未覆盖原文件，另存副本以保留当前修改。");
    const suggestedName = saveAs ? name.replace(/(\.md|\.markdown)$/i, " 副本$1") : name;
    handle ??= await picker.showSaveFilePicker!({ types, suggestedName });
    if (
      saveAs &&
      this.handle &&
      (handle === this.handle || (await handle.isSameEntry?.(this.handle)))
    )
      throw new Error("不能覆盖原文件，选择其他文件名或位置保存副本。");
    const writer = await handle.createWritable();
    try {
      await writer.write(content);
      await writer.close();
    } catch (error) {
      await writer.abort().catch(() => {});
      throw error;
    }
    this.lastModified = (await handle.getFile()).lastModified;
    this.handle = handle;
    return handle.name;
  }
}
