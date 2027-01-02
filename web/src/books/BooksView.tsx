import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { BookOpen, FolderOpen, RefreshCw, Search, X } from "lucide-react";
import { serviceOrigin } from "@/contracts/serviceOrigin";
import { restoreFocus } from "@/design-system";
import {
  fetchRemoteBookProgress,
  loadLocalBookProgress,
  mergeBookProgress,
  pushRemoteBookProgress,
  saveLocalBookProgressMap,
  type BookProgressEntry,
  type BookProgressMap,
} from "./bookProgressStore";
import { PdfReader } from "./PdfReader";
import "./books.css";

export type BookKind = "book" | "outline" | "collection" | "paper";

export interface VaultBook {
  path: string;
  title: string;
  rawTitle?: string;
  year?: string;
  folder: string;
  category: string;
  kind?: BookKind;
  size: number;
  mtimeMs: number;
}

interface ActiveBook {
  title: string;
  baseUrl: string;
  vaultPath?: string;
  bookKey: string;
  page: number;
  offsetRatio: number;
}

type ShelfTab = "全部" | "数学一" | "408" | "大纲" | "合订本" | "真题单卷";

const SHELF_TABS: ShelfTab[] = ["全部", "数学一", "408", "大纲", "合订本", "真题单卷"];
const MAX_RECENT_BOOKS = 6;

function encodeVaultPath(relPath: string): string {
  return relPath
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
}

function buildVaultPdfUrl(relPath: string): string {
  if (relPath.startsWith("math-books/")) {
    return `${serviceOrigin}/api/practice/books/file?path=${encodeURIComponent(relPath)}`;
  }
  return `${serviceOrigin}/vault-assets/${encodeVaultPath(relPath)}`;
}

function buildCoverUrl(relPath: string): string {
  return `${serviceOrigin}/api/practice/books/cover?path=${encodeURIComponent(relPath)}`;
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.round(bytes))} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${Math.round(kb)} KB`;
  const mb = kb / 1024;
  return mb >= 100 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`;
}

function formatBookMeta(book: VaultBook): string {
  const size = formatFileSize(book.size);
  return book.year ? `${book.year} · ${size}` : size;
}

function formatProgressBadge(entry: BookProgressEntry): string {
  return entry.numPages ? `第 ${entry.page} / ${entry.numPages} 页` : `第 ${entry.page} 页`;
}

function progressPercent(entry: BookProgressEntry | undefined): number {
  if (!entry?.numPages || entry.numPages <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((entry.page / entry.numPages) * 100)));
}

function matchesSearch(book: VaultBook, q: string): boolean {
  if (!q) return true;
  return (
    book.title.toLowerCase().includes(q) ||
    (book.rawTitle?.toLowerCase().includes(q) ?? false) ||
    book.folder.toLowerCase().includes(q) ||
    book.category.toLowerCase().includes(q) ||
    (book.year?.toLowerCase().includes(q) ?? false)
  );
}

interface CoverCardProps {
  book: VaultBook;
  progress?: BookProgressEntry;
  onOpen: (book: VaultBook) => void;
}

const CoverCard: React.FC<CoverCardProps> = React.memo(function CoverCard({
  book,
  progress,
  onOpen,
}) {
  const [failed, setFailed] = useState(false);
  const pct = progressPercent(progress);
  return (
    <button
      type="button"
      className="mw-book-card"
      data-book-path={book.path}
      onClick={() => onOpen(book)}
      title={book.rawTitle && book.rawTitle !== book.title ? book.rawTitle : book.title}
    >
      <div className="mw-book-cover">
        {failed ? (
          <div className="mw-book-cover-fallback" aria-hidden="true">
            <BookOpen size={22} />
            <span>{book.category}</span>
          </div>
        ) : (
          <img
            src={buildCoverUrl(book.path)}
            alt={book.title}
            loading="lazy"
            decoding="async"
            onError={() => setFailed(true)}
          />
        )}
        {progress ? (
          <span className="mw-book-page-badge">{formatProgressBadge(progress)}</span>
        ) : null}
        {pct > 0 ? (
          <span className="mw-book-progress-track" aria-hidden="true">
            <span className="mw-book-progress-fill" style={{ width: `${pct}%` }} />
          </span>
        ) : null}
      </div>
      <span className="mw-book-title">{book.title}</span>
      <span className="mw-book-meta">{formatBookMeta(book)}</span>
    </button>
  );
});

export const BooksView: React.FC = () => {
  const [books, setBooks] = useState<VaultBook[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<ShelfTab>("全部");
  const [progressMap, setProgressMap] = useState<BookProgressMap>(() => loadLocalBookProgress());
  const [active, setActive] = useState<ActiveBook | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const shelfRef = useRef<HTMLElement | null>(null);
  const lastOpenedBookPathRef = useRef<string | null>(null);
  const activeBlobUrlRef = useRef<string | null>(null);
  const searchId = useId();

  const releaseBlobUrl = useCallback(() => {
    if (activeBlobUrlRef.current) {
      URL.revokeObjectURL(activeBlobUrlRef.current);
      activeBlobUrlRef.current = null;
    }
  }, []);

  useEffect(() => releaseBlobUrl, [releaseBlobUrl]);

  const fetchBooks = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`${serviceOrigin}/api/practice/books`);
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        console.warn(`[Books] HTTP ${res.status}`);
        throw new Error(data.error || "无法加载书架，重试一次。");
      }
      const payload = (await res.json()) as { books?: VaultBook[] };
      setBooks(Array.isArray(payload.books) ? payload.books : []);
    } catch (err) {
      const msg =
        err instanceof Error && /[\u4e00-\u9fff]/.test(err.message)
          ? err.message
          : "无法加载书架，检查工作台服务后重试。";
      if (msg === "无法加载书架，检查工作台服务后重试。") console.warn("[Books]", err);
      setError(msg);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchBooks();
  }, [fetchBooks]);

  // Pull server-synced reading progress so desktop app and browser stay aligned.
  useEffect(() => {
    let cancelled = false;
    void fetchRemoteBookProgress().then((remote) => {
      if (cancelled || !remote) return;
      setProgressMap((prev) => {
        const merged = mergeBookProgress(prev, remote);
        saveLocalBookProgressMap(merged);
        return merged;
      });
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const persistProgress = useCallback(
    (bookKey: string, patch: { page: number; offsetRatio?: number; numPages?: number }) => {
      const safePage = patch.page > 0 ? Math.round(patch.page) : 1;
      const safeOffset =
        typeof patch.offsetRatio === "number" && Number.isFinite(patch.offsetRatio)
          ? Math.max(0, Math.min(1, Math.round(patch.offsetRatio * 10000) / 10000))
          : 0;
      let nextEntry: BookProgressEntry | null = null;
      setProgressMap((prev) => {
        const existing = prev[bookKey];
        const numPages = patch.numPages ?? existing?.numPages;
        nextEntry = {
          page: safePage,
          offsetRatio: safeOffset,
          ...(numPages && numPages >= safePage ? { numPages } : {}),
          updatedAt: Date.now(),
        };
        const updated = { ...prev, [bookKey]: nextEntry };
        saveLocalBookProgressMap(updated);
        return updated;
      });
      if (nextEntry) pushRemoteBookProgress(bookKey, nextEntry);
    },
    [],
  );

  const booksByPath = useMemo(() => {
    const map = new Map<string, VaultBook>();
    for (const b of books) map.set(b.path, b);
    return map;
  }, [books]);

  const openVaultBook = useCallback(
    (entry: { path: string; title: string }, initialOverride?: BookProgressEntry) => {
      releaseBlobUrl();
      lastOpenedBookPathRef.current = entry.path;
      const saved = initialOverride ?? progressMap[entry.path];
      const page = saved?.page ?? 1;
      const offsetRatio = saved?.offsetRatio ?? 0;
      setActive({
        title: entry.title,
        baseUrl: buildVaultPdfUrl(entry.path),
        vaultPath: entry.path,
        bookKey: entry.path,
        page,
        offsetRatio,
      });
      persistProgress(entry.path, { page, offsetRatio, numPages: saved?.numPages });
    },
    [persistProgress, progressMap, releaseBlobUrl],
  );

  const handlePickLocalPdf = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (!file) return;
      releaseBlobUrl();
      const url = URL.createObjectURL(file);
      activeBlobUrlRef.current = url;
      const title = file.name.replace(/\.pdf$/i, "");
      const bookKey = `local:${title}`;
      const saved = progressMap[bookKey];
      setActive({
        title,
        baseUrl: url,
        bookKey,
        page: saved?.page ?? 1,
        offsetRatio: saved?.offsetRatio ?? 0,
      });
    },
    [progressMap, releaseBlobUrl],
  );

  const handleCloseReader = useCallback(() => {
    releaseBlobUrl();
    const targetPath = lastOpenedBookPathRef.current;
    setActive(null);
    window.requestAnimationFrame(() => {
      const targetBtn = targetPath
        ? shelfRef.current?.querySelector<HTMLElement>(
            `[data-book-path="${CSS.escape(targetPath)}"]`,
          )
        : null;
      restoreFocus(targetBtn, searchInputRef.current);
    });
  }, [releaseBlobUrl]);

  const handleReaderPageChange = useCallback(
    (nextPage: number) => {
      if (!active?.bookKey) return;
      const existing = progressMap[active.bookKey];
      persistProgress(active.bookKey, {
        page: nextPage,
        offsetRatio: existing?.page === nextPage ? existing.offsetRatio : 0,
        numPages: existing?.numPages,
      });
    },
    [active, persistProgress, progressMap],
  );

  const handleReaderProgressChange = useCallback(
    (progress: { page: number; offsetRatio: number; numPages: number }) => {
      if (!active?.bookKey) return;
      persistProgress(active.bookKey, progress);
    },
    [active, persistProgress],
  );

  const normalizedQuery = query.trim().toLowerCase();

  const shelfSections = useMemo(() => {
    const q = normalizedQuery;
    const isBook = (b: VaultBook) => (b.kind ?? "book") === "book";
    const isOutline = (b: VaultBook) => b.kind === "outline";
    const isCollection = (b: VaultBook) => b.kind === "collection";
    const isPaper = (b: VaultBook) => b.kind === "paper";

    if (tab === "真题单卷") {
      return [];
    }

    const groups: Array<{ label: string; items: VaultBook[] }> = [];
    if (tab === "全部" || tab === "数学一") {
      const items = books.filter(
        (b) => isBook(b) && b.category === "数学一" && matchesSearch(b, q),
      );
      if (items.length) groups.push({ label: "数学一", items });
    }
    if (tab === "全部" || tab === "408") {
      const items = books.filter((b) => isBook(b) && b.category === "408" && matchesSearch(b, q));
      if (items.length) groups.push({ label: "408", items });
    }
    if (tab === "全部" || tab === "大纲") {
      const items = books.filter((b) => isOutline(b) && matchesSearch(b, q));
      if (items.length) groups.push({ label: "大纲", items });
    }
    if (tab === "全部" || tab === "合订本") {
      const items = books.filter((b) => isCollection(b) && matchesSearch(b, q));
      if (items.length) groups.push({ label: "合订本", items });
    }
    if (tab === "全部") {
      const other = books.filter(
        (b) =>
          isBook(b) &&
          b.category !== "数学一" &&
          b.category !== "408" &&
          !isPaper(b) &&
          matchesSearch(b, q),
      );
      if (other.length) groups.push({ label: "其他", items: other });
    }
    return groups;
  }, [books, normalizedQuery, tab]);

  const paperGroups = useMemo(() => {
    if (tab !== "真题单卷" && !normalizedQuery) return [];
    const q = normalizedQuery;
    const papers = books.filter((b) => b.kind === "paper" && matchesSearch(b, q));
    if (tab !== "真题单卷" && shelfSections.length > 0) return [];
    const map = new Map<string, VaultBook[]>();
    for (const p of papers) {
      const key = `${p.category} · ${p.folder || "单卷"}`;
      const list = map.get(key) ?? [];
      list.push(p);
      map.set(key, list);
    }
    return [...map.entries()];
  }, [books, normalizedQuery, shelfSections.length, tab]);

  const recentBooks = useMemo(() => {
    if (normalizedQuery || tab !== "全部") return [];
    return Object.entries(progressMap)
      .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
      .map(([bookPath, progress]) => {
        const book = booksByPath.get(bookPath);
        return book ? { book, progress } : null;
      })
      .filter((x): x is { book: VaultBook; progress: BookProgressEntry } => Boolean(x))
      .slice(0, MAX_RECENT_BOOKS);
  }, [booksByPath, normalizedQuery, progressMap, tab]);

  const hiddenInput = (
    <input
      ref={fileInputRef}
      type="file"
      accept="application/pdf,.pdf"
      className="mw-books-file-input"
      onChange={handlePickLocalPdf}
      tabIndex={-1}
      aria-hidden="true"
    />
  );

  if (active) {
    return (
      <>
        {hiddenInput}
        <PdfReader
          key={active.baseUrl}
          bookKey={active.bookKey}
          title={active.title}
          url={active.baseUrl}
          initialPage={active.page}
          initialOffsetRatio={active.offsetRatio}
          onBack={handleCloseReader}
          onPickLocal={() => fileInputRef.current?.click()}
          onPageChange={handleReaderPageChange}
          onProgressChange={handleReaderProgressChange}
        />
      </>
    );
  }

  return (
    <section
      ref={shelfRef}
      className="mw-books mw-books-shelf"
      aria-label="书架"
      data-testid="books-shelf"
    >
      {hiddenInput}
      <div className="mw-books-inner">
        <header className="mw-books-head">
          <h1>书架</h1>
          <div className="mw-books-actions">
            <div className="mw-books-search">
              <label htmlFor={searchId} className="wb-sr-only">
                搜索书籍
              </label>
              <Search size={14} aria-hidden="true" />
              <input
                ref={searchInputRef}
                id={searchId}
                type="search"
                placeholder="搜索书名、科目或年份"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              {query ? (
                <button
                  type="button"
                  className="mw-books-clear"
                  aria-label="清空搜索"
                  onClick={() => {
                    setQuery("");
                    window.requestAnimationFrame(() => searchInputRef.current?.focus());
                  }}
                >
                  <X size={13} aria-hidden="true" />
                </button>
              ) : null}
            </div>
            <button
              type="button"
              className="mw-books-btn"
              onClick={() => fileInputRef.current?.click()}
            >
              <FolderOpen size={14} aria-hidden="true" />
              <span>打开本地 PDF</span>
            </button>
            <button
              type="button"
              className="mw-books-btn is-icon"
              aria-label="刷新书架"
              title="刷新书架"
              aria-disabled={loading || undefined}
              onClick={() => {
                if (!loading) void fetchBooks();
              }}
            >
              <RefreshCw
                size={14}
                className={loading ? "mw-books-spin" : undefined}
                aria-hidden="true"
              />
            </button>
          </div>
        </header>

        <nav className="mw-books-cats" aria-label="分类筛选">
          {SHELF_TABS.map((name) => (
            <button
              key={name}
              type="button"
              className={`mw-books-cat ${tab === name ? "is-active" : ""}`}
              aria-pressed={tab === name}
              onClick={() => setTab(name)}
            >
              {name}
            </button>
          ))}
        </nav>

        {error ? (
          <div className="mw-books-error" role="alert">
            <span>{error}</span>
            <button type="button" className="mw-books-btn" onClick={() => void fetchBooks()}>
              重试
            </button>
          </div>
        ) : null}

        {loading && books.length === 0 ? (
          <p className="mw-books-empty">正在加载书架…</p>
        ) : (
          <>
            {recentBooks.length > 0 ? (
              <section className="mw-books-group" aria-label="最近阅读">
                <h2>
                  <span>最近阅读</span>
                </h2>
                <div className="mw-book-grid">
                  {recentBooks.map(({ book, progress }) => (
                    <CoverCard
                      key={book.path}
                      book={book}
                      progress={progress}
                      onOpen={(b) => openVaultBook(b, progress)}
                    />
                  ))}
                </div>
              </section>
            ) : null}

            {shelfSections.map(({ label, items }) => (
              <section key={label} className="mw-books-group">
                <h2>
                  <span>{label}</span>
                  <span className="mw-books-group-count">{items.length}</span>
                </h2>
                <div className="mw-book-grid">
                  {items.map((book) => (
                    <CoverCard
                      key={book.path}
                      book={book}
                      progress={progressMap[book.path]}
                      onOpen={openVaultBook}
                    />
                  ))}
                </div>
              </section>
            ))}

            {paperGroups.map(([group, items]) => (
              <section key={group} className="mw-books-group">
                <h2>
                  <span>{group}</span>
                  <span className="mw-books-group-count">{items.length}</span>
                </h2>
                <div className="mw-books-list">
                  {items.map((book) => {
                    const entry = progressMap[book.path];
                    return (
                      <button
                        key={book.path}
                        type="button"
                        className="mw-books-row"
                        data-book-path={book.path}
                        onClick={() => openVaultBook(book)}
                      >
                        <BookOpen size={15} className="mw-books-row-icon" aria-hidden="true" />
                        <span className="mw-books-row-title">{book.title}</span>
                        {entry ? (
                          <span className="mw-books-row-page">
                            {entry.numPages
                              ? `第 ${entry.page} / ${entry.numPages} 页`
                              : `第 ${entry.page} 页`}
                          </span>
                        ) : null}
                        <span className="mw-books-row-meta">{formatFileSize(book.size)}</span>
                      </button>
                    );
                  })}
                </div>
              </section>
            ))}

            {shelfSections.length === 0 && paperGroups.length === 0 && recentBooks.length === 0 ? (
              <p className="mw-books-empty">
                {normalizedQuery
                  ? "没有匹配的书籍"
                  : books.length > 0
                    ? "当前分类暂无书籍"
                    : "书架暂无书籍，可打开本地 PDF 阅读。"}
              </p>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
};
