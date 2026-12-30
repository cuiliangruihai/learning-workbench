import type { HeadingEntry, NoteRecord, WikiLinkRef } from "./types";

export function normPath(raw: string): string {
  return raw
    .replace(/\\/g, "/")
    .split("/")
    .filter((s) => s.length > 0 && s !== ".")
    .join("/");
}

export function parentFolder(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx < 0 ? "" : path.slice(0, idx);
}

export function baseName(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx < 0 ? path : path.slice(idx + 1);
}

export function extOf(name: string): string {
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

export function buildNoteRecord(path: string, content: string, mtimeMs: number): NoteRecord {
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
