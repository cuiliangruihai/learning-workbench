import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type {
  BacklinkEntry,
  CreateAttemptInput,
  DeckSummary,
  FolderEntry,
  Fsrs7ScheduleSnapshot,
  HeadingEntry,
  LearningAttemptRecord,
  NoteDocument,
  NoteRecord,
  ParsedFlashcard,
  RateCardInput,
  RateCardResult,
  ReviewQueueResponse,
  ReviewSessionSettings,
  SearchHit,
  SearchQuery,
  VaultChangeEvent,
  VaultStats,
  WikiLinkRef,
} from "./types";

export interface WorkbenchBackend {
  readonly kind: "tauri" | "web-fs" | "memory";
  getDefaultVaultPath(): Promise<string | null>;
  openVault(vaultPath?: string): Promise<VaultStats>;
  getVaultStats(): Promise<VaultStats>;
  listNotes(): Promise<NoteRecord[]>;
  listFolder(folder: string): Promise<FolderEntry[]>;
  readNote(path: string): Promise<NoteDocument>;
  writeNote(path: string, content: string): Promise<NoteDocument>;
  createNote(folder: string, title: string, content?: string | null): Promise<NoteDocument>;
  renamePath(oldPath: string, newPath: string): Promise<string>;
  movePath(path: string, targetFolder: string): Promise<string>;
  trashPath(path: string): Promise<void>;
  searchVault(query: SearchQuery): Promise<SearchHit[]>;
  getAllProperties(): Promise<string[]>;
  getBacklinks(path: string): Promise<BacklinkEntry[]>;
  resolveAssetUrl(target: string, fromNotePath?: string): Promise<string | null>;
  onVaultChange(handler: (event: VaultChangeEvent) => void): () => void;
  // Flashcards / Knowledge Cards
  listReviewDecks(): Promise<DeckSummary[]>;
  getReviewQueue(deckPath?: string | null, cram?: boolean): Promise<ReviewQueueResponse>;
  parseNoteCards(path: string, contentOverride?: string | null): Promise<ParsedFlashcard[]>;
  rateFlashcard(input: RateCardInput): Promise<RateCardResult>;
  undoLastRating(): Promise<Fsrs7ScheduleSnapshot | null>;
  updateReviewSettings(patch: Partial<ReviewSessionSettings>): Promise<ReviewSessionSettings>;
  readReviewScratch(): Promise<string>;
  writeReviewScratch(content: string): Promise<void>;
  createLearningAttempt(input: CreateAttemptInput): Promise<LearningAttemptRecord>;
  onReviewStateChange(handler: () => void): () => void;
}

export function isTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" && ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)
  );
}

export function isWebFsSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof (window as unknown as Record<string, unknown>).showDirectoryPicker === "function"
  );
}

function normPath(raw: string): string {
  return raw
    .replace(/\\/g, "/")
    .split("/")
    .filter((s) => s.length > 0 && s !== ".")
    .join("/");
}

function parentFolder(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx < 0 ? "" : path.slice(0, idx);
}

function baseName(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx < 0 ? path : path.slice(idx + 1);
}

function extOf(name: string): string {
  const idx = name.lastIndexOf(".");
  return idx <= 0 ? "" : name.slice(idx + 1).toLowerCase();
}

function slugify(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s+/g, "-");
}

function parseYamlFrontmatterLite(content: string): {
  properties: Record<string, unknown>;
  body: string;
} {
  const m = /^---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(content);
  if (!m) return { properties: {}, body: content };
  const yaml = m[1];
  const body = content.slice(m[0].length);
  const props: Record<string, unknown> = {};
  const lines = yaml.split(/\r?\n/);
  let currentKey: string | null = null;
  let currentList: string[] | null = null;

  const flushList = () => {
    if (currentKey && currentList) {
      props[currentKey] = currentList;
      currentList = null;
    }
  };

  for (const rawLine of lines) {
    if (!rawLine.trim() || rawLine.trim().startsWith("#")) continue;
    const listMatch = /^\s+-\s*(.*)$/.exec(rawLine);
    if (listMatch && currentKey) {
      if (!currentList) currentList = [];
      const val = listMatch[1].trim().replace(/^['"]|['"]$/g, "");
      if (val) currentList.push(val);
      continue;
    }
    flushList();
    const kv = /^([^:#][^:]*?)\s*:\s*(.*)$/.exec(rawLine);
    if (!kv) continue;
    const key = kv[1].trim();
    const rawVal = kv[2].trim();
    currentKey = key;
    if (rawVal === "") {
      currentList = [];
    } else if (rawVal.startsWith("[") && rawVal.endsWith("]")) {
      props[key] = rawVal
        .slice(1, -1)
        .split(",")
        .map((s) => s.trim().replace(/^['"]|['"]$/g, ""))
        .filter(Boolean);
      currentKey = null;
    } else if (rawVal === "true" || rawVal === "false") {
      props[key] = rawVal === "true";
      currentKey = null;
    } else {
      props[key] = rawVal.replace(/^['"]|['"]$/g, "");
      currentKey = null;
    }
  }
  flushList();
  return { properties: props, body };
}

function buildNoteRecord(path: string, content: string, mtimeMs: number): NoteRecord {
  const clean = normPath(path);
  const name = baseName(clean);
  const title = name.replace(/\.md$/i, "");
  const folder = parentFolder(clean);
  const { properties, body } = parseYamlFrontmatterLite(content);

  const rawTags = properties.tags;
  const tags = Array.isArray(rawTags)
    ? rawTags.map((t) => String(t).replace(/^#/, "").trim()).filter(Boolean)
    : typeof rawTags === "string"
      ? rawTags
          .split(/[\s,]+/)
          .map((t) => t.replace(/^#/, "").trim())
          .filter(Boolean)
      : [];

  const humanReviewed =
    typeof properties.human_reviewed === "boolean" ? properties.human_reviewed : null;
  const aliases = Array.isArray(properties.aliases) ? properties.aliases.map((x) => String(x)) : [];
  const cssclasses = Array.isArray(properties.cssclasses)
    ? properties.cssclasses.map((x) => String(x))
    : [];

  const headings: HeadingEntry[] = [];
  const links: WikiLinkRef[] = [];
  const lines = content.split(/\r?\n/);
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*(?:```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const hm = /^(#{1,6})\s+(.+?)\s*$/.exec(line);
    if (hm) {
      headings.push({
        level: hm[1].length,
        text: hm[2],
        line: i + 1,
        slug: slugify(hm[2]),
      });
    }
    const wlRe = /(!)?\[\[([^\]]+)\]\]/g;
    let wm: RegExpExecArray | null;
    while ((wm = wlRe.exec(line)) !== null) {
      const inner = wm[2];
      const [targetAndHeading, aliasPart] = inner.split("|");
      const [targetPart, headingPart] = (targetAndHeading ?? "").split("#");
      links.push({
        raw: wm[0],
        target: (targetPart ?? "").trim(),
        heading: headingPart ? headingPart.trim() : null,
        alias: aliasPart ? aliasPart.trim() : null,
        isEmbed: Boolean(wm[1]),
        line: i + 1,
      });
    }
  }

  const snippet = body
    .replace(/^#+\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 140);

  return {
    path: clean,
    title,
    folder,
    ext: extOf(name),
    size: new TextEncoder().encode(content).byteLength,
    ctimeMs: mtimeMs,
    mtimeMs,
    tags,
    humanReviewed,
    aliases,
    cssclasses,
    properties,
    headings,
    links,
    backlinksCount: 0,
    wordCount: body.trim().length,
    isDraft: false,
    draftMissing: [],
    snippet,
  };
}

interface IndexedNote {
  readonly content: string;
  record: NoteRecord;
  // Reads and edits replace the entry, so the cached text lives only as long as this revision.
  lowerContent?: string;
}

function searchRecordsInMemory(docs: Map<string, IndexedNote>, query: SearchQuery): SearchHit[] {
  const q = query.text.trim().toLowerCase();
  const propFilters = (query.properties ?? []).map((p) => p.toLowerCase());
  const scope = query.folderScope ? normPath(query.folderScope).toLowerCase() : null;
  const limit = query.limit ?? 80;
  const matches: { record: NoteRecord; content: string; score: number; bodyIdx: number }[] = [];

  for (const note of docs.values()) {
    const { content, record } = note;
    if (scope && !record.path.toLowerCase().startsWith(scope)) continue;
    if (propFilters.length > 0) {
      const lowerProps = Object.keys(record.properties).map((k) => k.toLowerCase());
      if (!propFilters.every((p) => lowerProps.includes(p))) continue;
    }

    let score = 1;
    let bodyIdx = -1;
    if (q) {
      const titleLower = record.title.toLowerCase();
      score = titleLower === q ? 120 : titleLower.includes(q) ? 60 : 0;
      if (record.path.toLowerCase().includes(q)) score += 25;
      if (record.tags.some((t) => t.toLowerCase().includes(q))) score += 30;
      note.lowerContent ??= content.toLowerCase();
      bodyIdx = note.lowerContent.indexOf(q);
      if (bodyIdx >= 0) score += 15;
      if (score === 0) continue;
    }
    matches.push({ record, content, score, bodyIdx });
  }

  const sortBy = query.sortBy ?? "relevance";
  matches.sort((a, b) => {
    if (sortBy === "name") return a.record.title.localeCompare(b.record.title, "zh-CN");
    if (sortBy === "mtime" || sortBy === "recent") return b.record.mtimeMs - a.record.mtimeMs;
    return b.score - a.score || b.record.mtimeMs - a.record.mtimeMs;
  });

  // Only build excerpts and property lists for results that reach the UI.
  return matches.slice(0, limit).map(({ record, content, score, bodyIdx }) => {
    let snippet = record.snippet;
    if (bodyIdx >= 0) {
      snippet = content
        .slice(Math.max(0, bodyIdx - 32), bodyIdx + q.length + 64)
        .replace(/\s+/g, " ")
        .trim();
    }
    return {
      path: record.path,
      title: record.title,
      folder: record.folder,
      score,
      snippet,
      tags: record.tags,
      humanReviewed: record.humanReviewed,
      mtimeMs: record.mtimeMs,
      ctimeMs: record.ctimeMs,
      isDraft: record.isDraft,
      matchedProperties: propFilters.length
        ? Object.keys(record.properties).filter((k) => propFilters.includes(k.toLowerCase()))
        : [],
    };
  });
}

function resolveBacklinksInMemory(
  docs: Map<string, IndexedNote>,
  targetPath: string,
): BacklinkEntry[] {
  const clean = normPath(targetPath);
  const stem = baseName(clean).replace(/\.md$/i, "").toLowerCase();
  const noExt = clean.replace(/\.md$/i, "").toLowerCase();
  const out: BacklinkEntry[] = [];
  for (const { content, record } of docs.values()) {
    if (record.path === clean) continue;
    const matched = record.links.filter((l) => {
      const t = l.target.replace(/\.md$/i, "").toLowerCase();
      return t === stem || t === noExt;
    });
    if (matched.length === 0) continue;
    const lines = content.split(/\r?\n/);
    for (const ref of matched) {
      out.push({
        path: record.path,
        title: record.title,
        line: ref.line,
        snippet: (lines[ref.line - 1] ?? "").trim().slice(0, 180),
      });
    }
  }
  return out;
}

function resolveRelativeAssetPath(target: string, fromNotePath?: string): string {
  const raw = target.trim().replace(/\\/g, "/");
  if (!fromNotePath || raw.startsWith("/")) return normPath(raw);
  const baseParts = parentFolder(normPath(fromNotePath)).split("/").filter(Boolean);
  for (const seg of raw.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") baseParts.pop();
    else baseParts.push(seg);
  }
  return baseParts.join("/");
}

const DEFAULT_REVIEW_SETTINGS: ReviewSessionSettings = {
  ratingMode: "four-button",
  showIntervals: true,
  autoPlayAudio: false,
  desiredRetention: 0.9,
  maximumInterval: 36500,
};

function parseCardsLite(
  path: string,
  content: string,
  schedules: Map<string, Fsrs7ScheduleSnapshot>,
): ParsedFlashcard[] {
  const lines = content.split(/\r?\n/);
  const deckMatch = content.match(/#flashcards(?:\/[^\s#,;:]+)*/);
  const deckPath = deckMatch ? deckMatch[0] : "#flashcards";
  const cards: ParsedFlashcard[] = [];
  const title = (path.split("/").pop() ?? path).replace(/\.md$/i, "");
  let heading = title;
  let i = 0;
  if (lines[0]?.trim() === "---") {
    i = 1;
    while (i < lines.length && lines[i].trim() !== "---") i++;
    i++;
  }
  while (i < lines.length) {
    const line = lines[i];
    const hm = line.match(/^#{1,6}\s+(.+)$/);
    if (hm) {
      heading = `${title} > ${hm[1].trim()}`;
      i++;
      continue;
    }
    if (line.includes("::")) {
      const reversed = line.includes(":::");
      const sep = reversed ? ":::" : "::";
      const idx = line.indexOf(sep);
      const front = line.slice(0, idx).trim();
      let back = line.slice(idx + sep.length).trim();
      const bidMatch = back.match(/\s*(\^sr-id-[A-Za-z0-9_-]+)\s*$/);
      const blockId = bidMatch ? bidMatch[1] : null;
      if (bidMatch) back = back.slice(0, bidMatch.index).trim();
      if (front && back) {
        const id = `${path}::${blockId ?? `L${i + 1}`}::0`;
        const schedule = schedules.get(id) ?? null;
        cards.push({
          id,
          notePath: path,
          blockId,
          cardIndexInQuestion: 0,
          deckPath,
          cardType: reversed ? "single-reversed" : "single",
          context: heading,
          front,
          back,
          startLine: i + 1,
          endLine: i + 1,
          separatorLine: i + 1,
          audioEmbeds: [...back.matchAll(/!\[\[([^\]]+\.(?:mp3|wav|m4a|ogg))\]\]/gi)].map(
            (m) => m[1],
          ),
          knowledgeLinks: [],
          schedule,
          status: !schedule ? "new" : schedule.dueAtMs <= Date.now() ? "due" : "scheduled",
        });
      }
    } else if (line.trim() === "?" || line.trim() === "??") {
      let start = i - 1;
      while (start > 0 && lines[start - 1].trim() && !lines[start - 1].startsWith("#")) start--;
      let end = i + 1;
      while (end + 1 < lines.length && lines[end + 1].trim() && !lines[end + 1].startsWith("#"))
        end++;
      const front = lines.slice(start, i).join("\n").trim();
      const backRaw = lines
        .slice(i + 1, end + 1)
        .join("\n")
        .trim();
      const bidMatch = backRaw.match(/\s*(\^sr-id-[A-Za-z0-9_-]+)\s*$/);
      const blockId = bidMatch ? bidMatch[1] : null;
      const back = bidMatch ? backRaw.slice(0, bidMatch.index).trim() : backRaw;
      if (front && back) {
        const id = `${path}::${blockId ?? `L${start + 1}`}::0`;
        const schedule = schedules.get(id) ?? null;
        cards.push({
          id,
          notePath: path,
          blockId,
          cardIndexInQuestion: 0,
          deckPath,
          cardType: line.trim() === "??" ? "multi-reversed" : "multi",
          context: heading,
          front,
          back,
          startLine: start + 1,
          endLine: end + 1,
          separatorLine: i + 1,
          audioEmbeds: [],
          knowledgeLinks: [],
          schedule,
          status: !schedule ? "new" : schedule.dueAtMs <= Date.now() ? "due" : "scheduled",
        });
        i = end;
      }
    }
    i++;
  }
  return cards;
}

function buildDecksFromDocs(
  docs: Iterable<[string, { content: string }]>,
  schedules: Map<string, Fsrs7ScheduleSnapshot>,
): DeckSummary[] {
  const map = new Map<string, { due: number; newC: number; learn: number; total: number }>();
  for (const [p, entry] of docs) {
    if (!p.endsWith(".md")) continue;
    for (const c of parseCardsLite(p, entry.content, schedules)) {
      const cur = map.get(c.deckPath) ?? { due: 0, newC: 0, learn: 0, total: 0 };
      cur.total++;
      if (c.status === "new") cur.newC++;
      else if (c.status === "due") cur.due++;
      else if (c.status === "learning") cur.learn++;
      map.set(c.deckPath, cur);
    }
  }
  return [...map.entries()].map(([path, s]) => ({
    path,
    name: path.split("/").pop() ?? path,
    depth: Math.max(0, path.split("/").length - 1),
    dueCount: s.due,
    newCount: s.newC,
    learningCount: s.learn,
    totalCount: s.total,
    children: [],
  }));
}

function buildQueueFromDocs(
  docs: Iterable<[string, { content: string }]>,
  schedules: Map<string, Fsrs7ScheduleSnapshot>,
  settings: ReviewSessionSettings,
  deckPath?: string | null,
  cram = false,
): ReviewQueueResponse {
  const all: ParsedFlashcard[] = [];
  for (const [p, entry] of docs) {
    if (!p.endsWith(".md")) continue;
    for (const c of parseCardsLite(p, entry.content, schedules)) {
      if (deckPath && c.deckPath !== deckPath && !c.deckPath.startsWith(`${deckPath}/`)) continue;
      if (cram || c.status !== "scheduled") all.push(c);
    }
  }
  return {
    deckPath: deckPath ?? "#flashcards",
    cram,
    dueCount: all.filter((c) => c.status === "due").length,
    newCount: all.filter((c) => c.status === "new").length,
    learningCount: all.filter((c) => c.status === "learning").length,
    cards: all,
    settings: { ...settings },
  };
}

function rateCardLite(
  input: RateCardInput,
  schedules: Map<string, Fsrs7ScheduleSnapshot>,
): RateCardResult {
  const now = input.nowMs ?? Date.now();
  const days =
    input.rating === 1 ? 1 / 1440 : input.rating === 2 ? 1 : input.rating === 3 ? 4.78 : 11.78;
  const dueAtMs = Math.round(now + days * 86_400_000);
  const blockId = input.blockId ?? `^sr-id-mem${Math.random().toString(36).slice(2, 10)}`;
  const prev = schedules.get(input.cardId);
  const schedule: Fsrs7ScheduleSnapshot = {
    cardId: input.cardId,
    dueAtMs,
    dueIso: new Date(dueAtMs).toISOString(),
    scheduledDays: days,
    stability: input.rating === 1 ? 0.1104 : 3.9221,
    stabilityFast: input.rating === 1 ? 0.08832 : 3.13768,
    difficulty: input.rating === 1 ? 6.1686 : 3.5307,
    state: input.rating === 1 ? 1 : 2,
    reps: (prev?.reps ?? 0) + 1,
    lapses: (prev?.lapses ?? 0) + (input.rating === 1 ? 1 : 0),
    learningStep: 0,
    lastReviewAtMs: now,
    lastReviewIso: new Date(now).toISOString(),
    retrievability: 0.9,
    algorithm: "fsrs7",
  };
  if (!input.cram) schedules.set(input.cardId, schedule);
  return {
    cardId: input.cardId,
    blockId,
    notePath: input.notePath,
    schedule,
    nextIntervalLabel:
      days < 1 ? `${Math.max(1, Math.round(days * 1440))} 分钟` : `${Math.round(days)} 天`,
    wroteBlockId: !input.blockId && !input.cram,
    canUndo: true,
  };
}

function makeAttemptLite(input: CreateAttemptInput): LearningAttemptRecord {
  const now = Date.now();
  return {
    id: `att-${now}-${Math.random().toString(36).slice(2, 7)}`,
    sourcePath: input.sourcePath,
    cardId: input.cardId ?? null,
    knowledgePaths: input.knowledgePaths ?? [],
    problemPrompt: input.problemPrompt,
    stuckStep: input.stuckStep ?? null,
    sourcePage: input.sourcePage ?? null,
    sourceLine: input.sourceLine ?? null,
    originalAttempt: input.originalAttempt,
    hints: input.hints ?? [],
    correction: input.correction ?? null,
    independentPass: Boolean(input.independentPass),
    retryDueDate: input.retryDueDate ?? new Date(now + 86_400_000).toISOString().slice(0, 10),
    retryHistory: [],
    createdAtMs: now,
    updatedAtMs: now,
  };
}

/**
 * Desktop backend backed by slimmed Tauri 2 + Rust (`mw-vault` + `mw-index`).
 */
export class TauriAdapter implements WorkbenchBackend {
  readonly kind = "tauri" as const;

  getDefaultVaultPath(): Promise<string | null> {
    return invoke<string | null>("get_default_vault_path");
  }

  openVault(vaultPath?: string): Promise<VaultStats> {
    return invoke<VaultStats>("open_vault", { vaultPath: vaultPath ?? "" });
  }

  getVaultStats(): Promise<VaultStats> {
    return invoke<VaultStats>("get_vault_stats");
  }

  listNotes(): Promise<NoteRecord[]> {
    return invoke<NoteRecord[]>("list_all_notes");
  }

  listFolder(folder: string): Promise<FolderEntry[]> {
    return invoke<FolderEntry[]>("list_folder", { folder });
  }

  readNote(path: string): Promise<NoteDocument> {
    return invoke<NoteDocument>("read_note", { path });
  }

  writeNote(path: string, content: string): Promise<NoteDocument> {
    return invoke<NoteDocument>("write_note", { path, content });
  }

  createNote(folder: string, title: string, content?: string | null): Promise<NoteDocument> {
    return invoke<NoteDocument>("create_note", {
      folder,
      title,
      content: content ?? null,
    });
  }

  renamePath(oldPath: string, newPath: string): Promise<string> {
    return invoke<string>("rename_path", { oldPath, newPath });
  }

  movePath(path: string, targetFolder: string): Promise<string> {
    return invoke<string>("move_path", { path, targetFolder });
  }

  trashPath(path: string): Promise<void> {
    return invoke<void>("trash_path", { path });
  }

  searchVault(query: SearchQuery): Promise<SearchHit[]> {
    return invoke<SearchHit[]>("search_notes", { query });
  }

  getAllProperties(): Promise<string[]> {
    return invoke<string[]>("get_all_properties");
  }

  getBacklinks(path: string): Promise<BacklinkEntry[]> {
    return invoke<BacklinkEntry[]>("get_backlinks", { path });
  }

  async resolveAssetUrl(target: string, fromNotePath?: string): Promise<string | null> {
    if (/^(https?:|data:|blob:|asset:)/i.test(target)) return target;
    const abs = await invoke<string | null>("resolve_asset", {
      target,
      fromNotePath: fromNotePath ?? null,
    });
    return abs ? convertFileSrc(abs) : null;
  }

  onVaultChange(handler: (event: VaultChangeEvent) => void): () => void {
    let active = true;
    let unlistenFn: (() => void) | null = null;
    void listen<VaultChangeEvent>("vault://changed", (ev) => {
      if (active) handler(ev.payload);
    }).then((fn) => {
      if (active) unlistenFn = fn;
      else fn();
    });
    return () => {
      active = false;
      if (unlistenFn) unlistenFn();
    };
  }

  listReviewDecks(): Promise<DeckSummary[]> {
    return invoke<DeckSummary[]>("list_review_decks");
  }

  getReviewQueue(deckPath?: string | null, cram = false): Promise<ReviewQueueResponse> {
    return invoke<ReviewQueueResponse>("get_review_queue", {
      deckPath: deckPath ?? null,
      cram,
    });
  }

  parseNoteCards(path: string, contentOverride?: string | null): Promise<ParsedFlashcard[]> {
    return invoke<ParsedFlashcard[]>("parse_note_cards", {
      path,
      contentOverride: contentOverride ?? null,
    });
  }

  rateFlashcard(input: RateCardInput): Promise<RateCardResult> {
    return invoke<RateCardResult>("rate_flashcard", { input });
  }

  undoLastRating(): Promise<Fsrs7ScheduleSnapshot | null> {
    return invoke<Fsrs7ScheduleSnapshot | null>("undo_last_rating");
  }

  updateReviewSettings(patch: Partial<ReviewSessionSettings>): Promise<ReviewSessionSettings> {
    return invoke<ReviewSessionSettings>("update_review_settings", { patch });
  }

  readReviewScratch(): Promise<string> {
    return invoke<string>("read_review_scratch");
  }

  writeReviewScratch(content: string): Promise<void> {
    return invoke<void>("write_review_scratch", { content });
  }

  createLearningAttempt(input: CreateAttemptInput): Promise<LearningAttemptRecord> {
    return invoke<LearningAttemptRecord>("create_learning_attempt", { input });
  }

  onReviewStateChange(handler: () => void): () => void {
    let active = true;
    let unlistenFn: (() => void) | null = null;
    void listen("review://state-changed", () => {
      if (active) handler();
    }).then((fn) => {
      if (active) unlistenFn = fn;
      else fn();
    });
    return () => {
      active = false;
      if (unlistenFn) unlistenFn();
    };
  }
}

type FsHandle = FileSystemDirectoryHandle | FileSystemFileHandle;
type WebNote = IndexedNote & { handle: FileSystemFileHandle };

const NOTE_READ_BATCH_SIZE = 8;

async function collectHandles(
  dir: FileSystemDirectoryHandle,
  prefix: string,
  handles: Map<string, FsHandle>,
): Promise<void> {
  const iter = (
    dir as unknown as {
      entries(): AsyncIterableIterator<[string, FsHandle]>;
    }
  ).entries();
  for await (const [name, handle] of iter) {
    if (name.startsWith(".") || name === "node_modules") continue;
    const rel = prefix ? `${prefix}/${name}` : name;
    handles.set(rel, handle);
    if (handle.kind === "directory") await collectHandles(handle, rel, handles);
  }
}

async function readWebNote(path: string, handle: FileSystemFileHandle): Promise<WebNote> {
  const file = await handle.getFile();
  const content = await file.text();
  return { content, record: buildNoteRecord(path, content, file.lastModified), handle };
}

async function indexWebNotes(handles: Map<string, FsHandle>): Promise<Map<string, WebNote>> {
  const docs = new Map<string, WebNote>();
  const batch: Promise<WebNote>[] = [];
  // Promise.all preserves directory order even if a later note finishes first.
  async function flush() {
    for (const note of await Promise.all(batch)) docs.set(note.record.path, note);
    batch.length = 0;
  }
  for (const [path, handle] of handles) {
    if (handle.kind !== "file" || !path.toLowerCase().endsWith(".md")) continue;
    batch.push(readWebNote(path, handle));
    if (batch.length === NOTE_READ_BATCH_SIZE) await flush();
  }
  if (batch.length) await flush();
  return docs;
}

/**
 * Web backend backed by Chromium File System Access API (`showDirectoryPicker`).
 * Opens local folders directly without any server.
 */
export class WebFsAdapter implements WorkbenchBackend {
  readonly kind = "web-fs" as const;
  private rootHandle: FileSystemDirectoryHandle | null = null;
  private docs = new Map<string, WebNote>();
  private openGeneration = 0;
  private allHandles = new Map<string, FsHandle>();
  private assetUrls = new Map<string, string>();
  private listeners = new Set<(event: VaultChangeEvent) => void>();
  private reviewListeners = new Set<() => void>();
  private cardSchedules = new Map<string, Fsrs7ScheduleSnapshot>();
  private reviewSettings: ReviewSessionSettings = { ...DEFAULT_REVIEW_SETTINGS };
  private reviewScratch = "";
  private lastIndexMs = 0;

  async getDefaultVaultPath(): Promise<string | null> {
    return null;
  }

  private emit(ev: VaultChangeEvent): void {
    for (const fn of this.listeners) fn(ev);
  }

  async openVault(): Promise<VaultStats> {
    if (!isWebFsSupported()) {
      throw new Error(
        "当前浏览器不支持本地目录直开（File System Access API），请使用 Chrome / Edge 或桌面版。",
      );
    }
    const start = performance.now();
    const picker = (
      window as unknown as {
        showDirectoryPicker(opts?: {
          mode?: "read" | "readwrite";
        }): Promise<FileSystemDirectoryHandle>;
      }
    ).showDirectoryPicker;
    const handle = await picker.call(window, { mode: "readwrite" });
    const generation = ++this.openGeneration;
    const handles = new Map<string, FsHandle>();
    await collectHandles(handle, "", handles);
    const docs = await indexWebNotes(handles);
    if (generation !== this.openGeneration) throw new DOMException("Aborted", "AbortError");

    // Publish only a complete index. A failed read leaves the current vault usable.
    this.rootHandle = handle;
    this.docs = docs;
    this.allHandles = handles;
    this.cardSchedules.clear();
    this.reviewScratch = "";
    for (const u of this.assetUrls.values()) URL.revokeObjectURL(u);
    this.assetUrls.clear();
    this.lastIndexMs = Math.round(performance.now() - start);
    return this.getVaultStats();
  }

  async getVaultStats(): Promise<VaultStats> {
    const records = [...this.docs.values()].map((d) => d.record);
    return {
      vaultRoot: this.rootHandle?.name ?? "",
      totalFiles: this.allHandles.size,
      markdownFiles: records.length,
      knowledgeFiles: records.filter((r) => r.folder === "knowledge").length,
      reviewedKnowledgeFiles: records.filter(
        (r) => r.folder === "knowledge" && r.humanReviewed === true,
      ).length,
      checkFiles: records.filter((r) => r.folder === "check").length,
      whatIOwnFiles: records.filter((r) => r.folder.startsWith("What I Own")).length,
      bookFiles: records.filter((r) => r.folder.startsWith("book")).length,
      indexDurationMs: this.lastIndexMs,
    };
  }

  async listNotes(): Promise<NoteRecord[]> {
    return [...this.docs.values()].map((d) => d.record);
  }

  async listFolder(folder: string): Promise<FolderEntry[]> {
    const norm = normPath(folder);
    const out: FolderEntry[] = [];
    const childCounts = new Map<string, number>();
    const prefix = norm ? norm + "/" : "";
    for (const [p, handle] of this.allHandles) {
      if (!p.startsWith(prefix)) continue;
      const parent = parentFolder(p);
      if (parent !== norm) {
        childCounts.set(parent, (childCounts.get(parent) ?? 0) + 1);
        continue;
      }
      const name = baseName(p);
      if (handle.kind === "directory") {
        out.push({
          path: p,
          name,
          isDir: true,
          ext: "",
          mtimeMs: 0,
          humanReviewed: null,
          tags: [],
          childCount: 0,
        });
      } else {
        const doc = this.docs.get(p);
        out.push({
          path: p,
          name,
          isDir: false,
          ext: extOf(name),
          mtimeMs: doc?.record.mtimeMs ?? 0,
          humanReviewed: doc?.record.humanReviewed ?? null,
          tags: doc?.record.tags ?? [],
          childCount: null,
        });
      }
    }
    for (const entry of out) {
      if (entry.isDir) entry.childCount = childCounts.get(entry.path) ?? 0;
    }
    return out;
  }

  private async ensureDirHandle(
    folder: string,
    create = false,
  ): Promise<FileSystemDirectoryHandle> {
    if (!this.rootHandle) throw new Error("请先打开一个本地目录");
    let cur = this.rootHandle;
    const norm = normPath(folder);
    if (!norm) return cur;
    for (const seg of norm.split("/")) {
      cur = await cur.getDirectoryHandle(seg, { create });
    }
    return cur;
  }

  async readNote(path: string): Promise<NoteDocument> {
    const clean = normPath(path);
    const entry = this.docs.get(clean);
    if (!entry) throw new Error(`找不到笔记：${clean}`);
    const file = await entry.handle.getFile();
    const content = await file.text();
    const record = buildNoteRecord(clean, content, file.lastModified);
    this.docs.set(clean, { content, record, handle: entry.handle });
    return { path: clean, content, mtimeMs: file.lastModified, size: file.size, meta: record };
  }

  async writeNote(path: string, content: string): Promise<NoteDocument> {
    const clean = normPath(path);
    const entry = this.docs.get(clean);
    if (!entry) throw new Error(`找不到笔记：${clean}`);
    const writable = await entry.handle.createWritable();
    await writable.write(content);
    await writable.close();
    const now = Date.now();
    const record = buildNoteRecord(clean, content, now);
    this.docs.set(clean, { content, record, handle: entry.handle });
    this.emit({ kind: "modified", path: clean, oldPath: null, internal: true, timestampMs: now });
    return { path: clean, content, mtimeMs: now, size: record.size, meta: record };
  }

  private async newFile(dir: FileSystemDirectoryHandle, name: string) {
    try {
      await dir.getFileHandle(name);
    } catch (error) {
      if ((error as DOMException).name !== "NotFoundError") throw error;
      return dir.getFileHandle(name, { create: true });
    }
    throw new Error("同名文件已存在，请换一个名称。");
  }

  // Browser file handles have no OS trash. Commit a byte-preserving copy
  // before removing a file, and bail out if another editor changed the source.
  private async relocate(path: string, destination: string) {
    const source = this.allHandles.get(path);
    if (source?.kind !== "file") throw new Error("仅支持移动当前目录中的文件。");
    const original = await source.getFile();
    const from = await this.ensureDirHandle(parentFolder(path));
    const to = await this.ensureDirHandle(parentFolder(destination), true);
    const target = await this.newFile(to, baseName(destination));
    const writer = await target.createWritable();
    await writer.write(original);
    await writer.close();
    const latest = await source.getFile();
    if (
      (await target.getFile()).size !== original.size ||
      latest.size !== original.size ||
      latest.lastModified !== original.lastModified
    ) {
      throw new Error("文件已变化或复制不完整，已保留原文件。请检查后重试。");
    }
    await from.removeEntry(baseName(path));
    this.docs.delete(path);
    this.allHandles.delete(path);
    return target;
  }

  async createNote(folder: string, title: string, content?: string | null): Promise<NoteDocument> {
    const cleanTitle = title.trim().replace(/\.md$/i, "");
    const cleanFolder = normPath(folder);
    const rel = cleanFolder ? `${cleanFolder}/${cleanTitle}.md` : `${cleanTitle}.md`;
    const dir = await this.ensureDirHandle(cleanFolder, true);
    const fh = await this.newFile(dir, `${cleanTitle}.md`);
    const body = content ?? "";
    const writable = await fh.createWritable();
    await writable.write(body);
    await writable.close();
    const now = Date.now();
    const record = buildNoteRecord(rel, body, now);
    this.allHandles.set(rel, fh);
    this.docs.set(rel, { content: body, record, handle: fh });
    this.emit({ kind: "created", path: rel, oldPath: null, internal: true, timestampMs: now });
    return { path: rel, content: body, mtimeMs: now, size: record.size, meta: record };
  }

  async renamePath(oldPath: string, newPath: string): Promise<string> {
    const oldClean = normPath(oldPath);
    const newClean = normPath(newPath);
    const doc = this.docs.get(oldClean);
    if (!doc) throw new Error("Web 端暂只支持重命名 Markdown 笔记");
    if (oldClean === newClean) return oldClean;
    const newFile = await this.relocate(oldClean, newClean);
    const file = await newFile.getFile();
    const content = await file.text();
    const now = file.lastModified;
    this.allHandles.set(newClean, newFile);
    this.docs.set(newClean, {
      content,
      record: buildNoteRecord(newClean, content, now),
      handle: newFile,
    });
    this.emit({
      kind: "renamed",
      path: newClean,
      oldPath: oldClean,
      internal: true,
      timestampMs: now,
    });
    return newClean;
  }

  async movePath(path: string, targetFolder: string): Promise<string> {
    const name = baseName(normPath(path));
    const dest = normPath(targetFolder) ? `${normPath(targetFolder)}/${name}` : name;
    return this.renamePath(path, dest);
  }

  async trashPath(path: string): Promise<void> {
    const clean = normPath(path);
    await this.relocate(clean, `.trash/${Date.now()}-${crypto.randomUUID()}/${clean}`);
    this.emit({
      kind: "deleted",
      path: clean,
      oldPath: null,
      internal: true,
      timestampMs: Date.now(),
    });
  }

  async searchVault(query: SearchQuery): Promise<SearchHit[]> {
    return searchRecordsInMemory(this.docs, query);
  }

  async getAllProperties(): Promise<string[]> {
    const set = new Set<string>();
    for (const d of this.docs.values()) {
      for (const k of Object.keys(d.record.properties)) set.add(k);
    }
    return [...set].sort();
  }

  async getBacklinks(path: string): Promise<BacklinkEntry[]> {
    return resolveBacklinksInMemory(this.docs, path);
  }

  async resolveAssetUrl(target: string, fromNotePath?: string): Promise<string | null> {
    if (/^(https?:|data:|blob:)/i.test(target)) return target;
    const rel = resolveRelativeAssetPath(target, fromNotePath);
    const cached = this.assetUrls.get(rel);
    if (cached) return cached;
    let handle = this.allHandles.get(rel);
    if (!handle) {
      const targetName = baseName(rel).toLowerCase();
      for (const [k, h] of this.allHandles.entries()) {
        if (h.kind === "file" && baseName(k).toLowerCase() === targetName) {
          handle = h;
          break;
        }
      }
    }
    if (!handle || handle.kind !== "file") return null;
    const file = await (handle as FileSystemFileHandle).getFile();
    const url = URL.createObjectURL(file);
    this.assetUrls.set(rel, url);
    return url;
  }

  onVaultChange(handler: (event: VaultChangeEvent) => void): () => void {
    this.listeners.add(handler);
    return () => {
      this.listeners.delete(handler);
    };
  }

  private emitReview(): void {
    for (const fn of this.reviewListeners) fn();
  }

  async listReviewDecks(): Promise<DeckSummary[]> {
    return buildDecksFromDocs(this.docs.entries(), this.cardSchedules);
  }

  async getReviewQueue(deckPath?: string | null, cram = false): Promise<ReviewQueueResponse> {
    return buildQueueFromDocs(
      this.docs.entries(),
      this.cardSchedules,
      this.reviewSettings,
      deckPath,
      cram,
    );
  }

  async parseNoteCards(path: string, contentOverride?: string | null): Promise<ParsedFlashcard[]> {
    const content = contentOverride ?? this.docs.get(normPath(path))?.content ?? "";
    return parseCardsLite(normPath(path), content, this.cardSchedules);
  }

  async rateFlashcard(input: RateCardInput): Promise<RateCardResult> {
    const res = rateCardLite(input, this.cardSchedules);
    this.emitReview();
    return res;
  }

  async undoLastRating(): Promise<Fsrs7ScheduleSnapshot | null> {
    return null;
  }

  async updateReviewSettings(
    patch: Partial<ReviewSessionSettings>,
  ): Promise<ReviewSessionSettings> {
    this.reviewSettings = { ...this.reviewSettings, ...patch };
    this.emitReview();
    return { ...this.reviewSettings };
  }

  async readReviewScratch(): Promise<string> {
    return this.reviewScratch;
  }

  async writeReviewScratch(content: string): Promise<void> {
    this.reviewScratch = content;
  }

  async createLearningAttempt(input: CreateAttemptInput): Promise<LearningAttemptRecord> {
    return makeAttemptLite(input);
  }

  onReviewStateChange(handler: () => void): () => void {
    this.reviewListeners.add(handler);
    return () => {
      this.reviewListeners.delete(handler);
    };
  }
}

/**
 * Deterministic in-memory adapter for unit & integration tests.
 */
export class MemoryBackendAdapter implements WorkbenchBackend {
  readonly kind = "memory" as const;
  private vaultRoot = "/mock-vault";
  private docs = new Map<string, IndexedNote>();
  private listeners = new Set<(event: VaultChangeEvent) => void>();
  private reviewListeners = new Set<() => void>();
  private cardSchedules = new Map<string, Fsrs7ScheduleSnapshot>();
  private reviewSettings: ReviewSessionSettings = { ...DEFAULT_REVIEW_SETTINGS };
  private reviewScratch = "";

  constructor(initialFiles: Record<string, string> = {}) {
    const now = Date.now();
    for (const [p, c] of Object.entries(initialFiles)) {
      const clean = normPath(p);
      this.docs.set(clean, { content: c, record: buildNoteRecord(clean, c, now) });
    }
  }

  private emit(ev: VaultChangeEvent): void {
    for (const fn of this.listeners) fn(ev);
  }

  /** Test helper to simulate an external disk edit. */
  simulateExternalWrite(path: string, content: string): void {
    const clean = normPath(path);
    const now = Date.now();
    this.docs.set(clean, { content, record: buildNoteRecord(clean, content, now) });
    this.emit({ kind: "modified", path: clean, oldPath: null, internal: false, timestampMs: now });
  }

  async getDefaultVaultPath(): Promise<string | null> {
    return this.vaultRoot;
  }

  async openVault(vaultPath?: string): Promise<VaultStats> {
    if (vaultPath) this.vaultRoot = vaultPath;
    return this.getVaultStats();
  }

  async getVaultStats(): Promise<VaultStats> {
    const recs = [...this.docs.values()].map((d) => d.record);
    return {
      vaultRoot: this.vaultRoot,
      totalFiles: recs.length,
      markdownFiles: recs.length,
      knowledgeFiles: recs.filter((r) => r.folder === "knowledge").length,
      reviewedKnowledgeFiles: recs.filter(
        (r) => r.folder === "knowledge" && r.humanReviewed === true,
      ).length,
      checkFiles: recs.filter((r) => r.folder === "check").length,
      whatIOwnFiles: 0,
      bookFiles: 0,
      indexDurationMs: 1,
    };
  }

  async listNotes(): Promise<NoteRecord[]> {
    return [...this.docs.values()].map((d) => d.record);
  }

  async listFolder(folder: string): Promise<FolderEntry[]> {
    const norm = normPath(folder);
    const dirs = new Map<string, number>();
    const files: FolderEntry[] = [];
    for (const [p, d] of this.docs.entries()) {
      const pf = parentFolder(p);
      if (pf === norm) {
        files.push({
          path: p,
          name: baseName(p),
          isDir: false,
          ext: extOf(p),
          mtimeMs: d.record.mtimeMs,
          humanReviewed: d.record.humanReviewed,
          tags: d.record.tags,
          childCount: null,
        });
      } else if (!norm || pf.startsWith(`${norm}/`)) {
        const rest = norm ? pf.slice(norm.length + 1) : pf;
        const firstSeg = rest.split("/")[0];
        if (firstSeg) {
          const dir = norm ? `${norm}/${firstSeg}` : firstSeg;
          dirs.set(dir, (dirs.get(dir) ?? 0) + 1);
        }
      }
    }
    return [
      ...[...dirs.keys()].sort().map((dp) => ({
        path: dp,
        name: baseName(dp),
        isDir: true,
        ext: "",
        mtimeMs: 0,
        humanReviewed: null,
        tags: [],
        childCount: dirs.get(dp)!,
      })),
      ...files.sort((a, b) => a.name.localeCompare(b.name, "zh-CN")),
    ];
  }

  async readNote(path: string): Promise<NoteDocument> {
    const clean = normPath(path);
    const d = this.docs.get(clean);
    if (!d) throw new Error(`not found: ${clean}`);
    return {
      path: clean,
      content: d.content,
      mtimeMs: d.record.mtimeMs,
      size: d.record.size,
      meta: d.record,
    };
  }

  async writeNote(path: string, content: string): Promise<NoteDocument> {
    const clean = normPath(path);
    const now = Date.now();
    const record = buildNoteRecord(clean, content, now);
    this.docs.set(clean, { content, record });
    this.emit({ kind: "modified", path: clean, oldPath: null, internal: true, timestampMs: now });
    return { path: clean, content, mtimeMs: now, size: record.size, meta: record };
  }

  async createNote(folder: string, title: string, content?: string | null): Promise<NoteDocument> {
    const cleanTitle = title.trim().replace(/\.md$/i, "");
    const cleanFolder = normPath(folder);
    const rel = cleanFolder ? `${cleanFolder}/${cleanTitle}.md` : `${cleanTitle}.md`;
    const body = content ?? "";
    const now = Date.now();
    const record = buildNoteRecord(rel, body, now);
    this.docs.set(rel, { content: body, record });
    this.emit({ kind: "created", path: rel, oldPath: null, internal: true, timestampMs: now });
    return { path: rel, content: body, mtimeMs: now, size: record.size, meta: record };
  }

  async renamePath(oldPath: string, newPath: string): Promise<string> {
    const oldClean = normPath(oldPath);
    const newClean = normPath(newPath);
    const d = this.docs.get(oldClean);
    if (!d) throw new Error(`not found: ${oldClean}`);
    const now = Date.now();
    this.docs.delete(oldClean);
    this.docs.set(newClean, {
      content: d.content,
      record: buildNoteRecord(newClean, d.content, now),
    });
    this.emit({
      kind: "renamed",
      path: newClean,
      oldPath: oldClean,
      internal: true,
      timestampMs: now,
    });
    return newClean;
  }

  async movePath(path: string, targetFolder: string): Promise<string> {
    const name = baseName(normPath(path));
    const dest = normPath(targetFolder) ? `${normPath(targetFolder)}/${name}` : name;
    return this.renamePath(path, dest);
  }

  async trashPath(path: string): Promise<void> {
    const clean = normPath(path);
    this.docs.delete(clean);
    this.emit({
      kind: "deleted",
      path: clean,
      oldPath: null,
      internal: true,
      timestampMs: Date.now(),
    });
  }

  async searchVault(query: SearchQuery): Promise<SearchHit[]> {
    return searchRecordsInMemory(this.docs, query);
  }

  async getAllProperties(): Promise<string[]> {
    const s = new Set<string>();
    for (const d of this.docs.values()) {
      for (const k of Object.keys(d.record.properties)) s.add(k);
    }
    return [...s].sort();
  }

  async getBacklinks(path: string): Promise<BacklinkEntry[]> {
    return resolveBacklinksInMemory(this.docs, path);
  }

  async resolveAssetUrl(target: string): Promise<string | null> {
    return /^(https?:|data:|blob:)/i.test(target) ? target : null;
  }

  onVaultChange(handler: (event: VaultChangeEvent) => void): () => void {
    this.listeners.add(handler);
    return () => {
      this.listeners.delete(handler);
    };
  }

  private emitReview(): void {
    for (const fn of this.reviewListeners) fn();
  }

  async listReviewDecks(): Promise<DeckSummary[]> {
    return buildDecksFromDocs(this.docs.entries(), this.cardSchedules);
  }

  async getReviewQueue(deckPath?: string | null, cram = false): Promise<ReviewQueueResponse> {
    return buildQueueFromDocs(
      this.docs.entries(),
      this.cardSchedules,
      this.reviewSettings,
      deckPath,
      cram,
    );
  }

  async parseNoteCards(path: string, contentOverride?: string | null): Promise<ParsedFlashcard[]> {
    const content = contentOverride ?? this.docs.get(normPath(path))?.content ?? "";
    return parseCardsLite(normPath(path), content, this.cardSchedules);
  }

  async rateFlashcard(input: RateCardInput): Promise<RateCardResult> {
    const res = rateCardLite(input, this.cardSchedules);
    this.emitReview();
    return res;
  }

  async undoLastRating(): Promise<Fsrs7ScheduleSnapshot | null> {
    return null;
  }

  async updateReviewSettings(
    patch: Partial<ReviewSessionSettings>,
  ): Promise<ReviewSessionSettings> {
    this.reviewSettings = { ...this.reviewSettings, ...patch };
    this.emitReview();
    return { ...this.reviewSettings };
  }

  async readReviewScratch(): Promise<string> {
    return this.reviewScratch;
  }

  async writeReviewScratch(content: string): Promise<void> {
    this.reviewScratch = content;
  }

  async createLearningAttempt(input: CreateAttemptInput): Promise<LearningAttemptRecord> {
    return makeAttemptLite(input);
  }

  onReviewStateChange(handler: () => void): () => void {
    this.reviewListeners.add(handler);
    return () => {
      this.reviewListeners.delete(handler);
    };
  }
}

let activeBackend: WorkbenchBackend | null = null;

export function getBackend(): WorkbenchBackend {
  if (!activeBackend) {
    activeBackend = isTauriRuntime() ? new TauriAdapter() : new WebFsAdapter();
  }
  return activeBackend;
}

export function setBackend(next: WorkbenchBackend | null): void {
  activeBackend = next;
}
