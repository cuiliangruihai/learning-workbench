import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

vi.mock("../PdfReader", () => ({
  PdfReader: ({
    title,
    url,
    initialPage,
    onBack,
    onPageChange,
  }: {
    title: string;
    url: string;
    initialPage: number;
    onBack: () => void;
    onPageChange: (page: number) => void;
  }) => (
    <div data-testid="books-reader" data-url={url} data-page={initialPage}>
      <h1>{title}</h1>
      <button type="button" onClick={() => onPageChange(11)}>
        跳到第11页
      </button>
      <button type="button" onClick={onBack}>
        书架
      </button>
    </div>
  ),
}));

import { BooksView, type VaultBook } from "../BooksView";

const SAMPLE_BOOKS: VaultBook[] = [
  {
    path: "math-books/线性代数.pdf",
    title: "研掌 线性代数",
    rawTitle: "考研数学你真的掌握了吗？线性代数",
    year: "研掌",
    folder: "考研数学你真的掌握了吗",
    category: "数学一",
    kind: "book",
    size: 68.1 * 1024 * 1024,
    mtimeMs: 1,
  },
  {
    path: "book/考研大纲/2027年考研数学一考试大纲.pdf",
    title: "考研数学一考试大纲",
    rawTitle: "2027年考研数学一考试大纲",
    year: "2027",
    folder: "考研大纲",
    category: "大纲",
    kind: "outline",
    size: 315 * 1024,
    mtimeMs: 2,
  },
  {
    path: "book/考研408/02_分年份真题单卷PDF/2009.pdf",
    title: "2009",
    rawTitle: "2009",
    year: "",
    folder: "分年份真题单卷PDF",
    category: "408",
    kind: "paper",
    size: 244 * 1024,
    mtimeMs: 3,
  },
];

describe("BooksView", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it("shows cover cards for real books, keeps single papers tucked away, persists reading page, and supports local files", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ books: SAMPLE_BOOKS })),
    );
    const revokeUrl = vi.fn();
    vi.stubGlobal("URL", {
      ...URL,
      createObjectURL: vi.fn(() => "blob:mock-local-pdf"),
      revokeObjectURL: revokeUrl,
    });

    render(<BooksView />);
    expect(await screen.findByText("研掌 线性代数")).toBeInTheDocument();
    expect(screen.getByText("研掌 · 68.1 MB")).toBeInTheDocument();
    expect(screen.queryByText("2009")).not.toBeInTheDocument();

    const coverImg = screen.getByAltText("研掌 线性代数") as HTMLImageElement;
    expect(coverImg.getAttribute("src")).toContain("/api/practice/books/cover?path=");

    fireEvent.click(screen.getByRole("button", { name: "真题单卷" }));
    expect(screen.getByText("2009")).toBeInTheDocument();
    expect(screen.queryByText("研掌 线性代数")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "大纲" }));
    expect(screen.getByText("考研数学一考试大纲")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "全部" }));
    fireEvent.change(screen.getByLabelText("搜索书籍"), { target: { value: "线性" } });
    expect(screen.getByText("研掌 线性代数")).toBeInTheDocument();
    expect(screen.queryByText("考研数学一考试大纲")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "清空搜索" }));
    fireEvent.click(screen.getByRole("button", { name: /研掌 线性代数/ }));

    const reader = await screen.findByTestId("books-reader");
    expect(reader.getAttribute("data-url")).toContain("/api/practice/books/file?path=");
    expect(reader.getAttribute("data-page")).toBe("1");

    fireEvent.click(screen.getByRole("button", { name: "跳到第11页" }));
    fireEvent.click(screen.getByRole("button", { name: "书架" }));
    expect(await screen.findByRole("region", { name: "最近阅读" })).toHaveTextContent("第 11 页");

    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    const localFile = new File(["%PDF-1.4"], "外置教材.pdf", { type: "application/pdf" });
    fireEvent.change(fileInput, { target: { files: [localFile] } });
    expect(await screen.findByTestId("books-reader")).toHaveAttribute(
      "data-url",
      "blob:mock-local-pdf",
    );

    fireEvent.click(screen.getByRole("button", { name: "书架" }));
    expect(revokeUrl).toHaveBeenCalledWith("blob:mock-local-pdf");
  });

  it("shows error recovery when shelf loading fails", async () => {
    let attempts = 0;
    const fetchMock = vi.fn(async (input: string) => {
      if (input.includes("/books/progress")) return Response.json({ progress: {} });
      attempts += 1;
      if (attempts === 1) {
        return new Response(JSON.stringify({ error: "读取失败" }), { status: 500 });
      }
      return Response.json({ books: SAMPLE_BOOKS });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<BooksView />);
    expect(await screen.findByRole("alert")).toHaveTextContent("读取失败");
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("研掌 线性代数")).toBeInTheDocument();
  });
});
