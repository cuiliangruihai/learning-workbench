export type FrontmatterValue = string | number | boolean | null | string[];

export interface FrontmatterSplit {
  hasFrontmatter: boolean;
  reservedKeys?: string[];
  rawYaml: string | null;
  properties: Record<string, FrontmatterValue>;
  body: string;
  /** 0-based count of lines before `body` begins (for mapping body lines -> 1-indexed doc lines). */
  lineOffset: number;
}

export const KNOWLEDGE_CORE_PROPERTIES = [
  "tags",
  "human_reviewed",
  "aliases",
  "cssclasses",
] as const;

export interface PropertySuggestionOptions {
  notePath: string;
  existingKeys: readonly string[];
  query: string;
  allProperties: readonly string[];
}

export function isKnowledgeRootNote(notePath: string): boolean {
  const normalized = notePath.replace(/\\/g, "/").replace(/^\/+/, "");
  return /^knowledge\/[^/]+\.md$/i.test(normalized);
}

/**
 * Computes frontmatter property key suggestions:
 * - In `knowledge/` root notes with an empty query, suggests ONLY unused core properties
 *   from `["tags", "human_reviewed", "aliases", "cssclasses"]`.
 * - When typing a non-empty query (or outside `knowledge/` root), searches `allProperties`.
 */
export function getPropertySuggestions(options: PropertySuggestionOptions): string[] {
  const existing = new Set(options.existingKeys.map((k) => k.trim().toLowerCase()));
  const q = options.query.trim().toLowerCase();

  if (!q && isKnowledgeRootNote(options.notePath)) {
    return KNOWLEDGE_CORE_PROPERTIES.filter((key) => !existing.has(key));
  }

  const unique: string[] = [];
  const seen = new Set<string>();
  for (const raw of options.allProperties) {
    const key = raw.trim();
    if (!key) continue;
    const lower = key.toLowerCase();
    if (existing.has(lower) || seen.has(lower)) continue;
    seen.add(lower);
    unique.push(key);
  }

  if (!q) {
    return unique.sort((a, b) => a.localeCompare(b));
  }

  return unique
    .filter((k) => k.toLowerCase().includes(q))
    .sort((a, b) => {
      const aStarts = a.toLowerCase().startsWith(q) ? 0 : 1;
      const bStarts = b.toLowerCase().startsWith(q) ? 0 : 1;
      if (aStarts !== bStarts) return aStarts - bStarts;
      return a.localeCompare(b);
    });
}

function unquoteYamlScalar(raw: string): string {
  const s = raw.trim();
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    return s.slice(1, -1).replace(/\\n/g, "\n").replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) {
    return s.slice(1, -1).replace(/''/g, "'");
  }
  return s;
}

function parseYamlScalar(raw: string): FrontmatterValue {
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed === "null" || trimmed === "~") return null;
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(trimmed)) {
    const num = Number(trimmed);
    if (Number.isFinite(num)) return num;
  }
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    const inner = trimmed.slice(1, -1).trim();
    if (!inner) return [];
    return splitYamlInlineList(inner).map((item) => unquoteYamlScalar(item));
  }
  return unquoteYamlScalar(trimmed);
}

function splitYamlInlineList(inner: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (quote) {
      cur += ch;
      if (ch === "\\" && quote === '"' && i + 1 < inner.length) {
        cur += inner[++i];
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === ",") {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

interface Field {
  line: number;
  items: number[];
  comment: string;
  value: FrontmatterValue;
}

function separateComment(source: string) {
  let quote = "";
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (quote) {
      if (c === "\\" && quote === '"') i++;
      else if (c === quote) quote = "";
    } else if (c === '"' || c === "'") quote = c;
    else if (c === "#" && (i === 0 || /\s/.test(source[i - 1]))) {
      const value = source.slice(0, i).trimEnd();
      return { value: value.trimStart(), comment: source.slice(value.length) };
    }
  }
  return { value: source.trim(), comment: "" };
}

// Only expose flat scalars and lists. Keep nested YAML and block strings in
// the original source so changing a different field cannot rewrite them.
function fieldsOf(lines: string[]) {
  const fields = new Map<string, Field>();
  const reserved = new Set<string>();
  let active = "";
  for (const [line, raw] of lines.entries()) {
    if (!raw.trim() || /^\s*#/.test(raw)) continue;
    if (/^\s/.test(raw)) {
      const field = fields.get(active);
      const item = /^\s+-\s+(.*)$/.exec(raw);
      if (field && item && Array.isArray(field.value) && !/^[^'"]*:\s/.test(item[1])) {
        field.items.push(line);
        field.value.push(unquoteYamlScalar(separateComment(item[1]).value));
      } else if (field) {
        fields.delete(active);
        reserved.add(active);
      }
      continue;
    }
    const pair = /^([^:#]+?):(.*)$/.exec(raw);
    active = pair?.[1].trim() ?? "";
    if (!pair || !active) continue;
    const { value, comment } = separateComment(pair[2]);
    if (/^[|>{&*!]/.test(value) || fields.has(active) || reserved.has(active)) {
      fields.delete(active);
      reserved.add(active);
      continue;
    }
    fields.set(active, { line, items: [], comment, value: value ? parseYamlScalar(value) : [] });
  }
  return { fields, reserved };
}

export function splitFrontmatter(markdown: string): FrontmatterSplit {
  const normalized = markdown.replace(/\r\n/g, "\n");
  const match = /^---[ \t]*\n([\s\S]*?)^(?:---|\.\.\.)[ \t]*(?:\n|$)/m.exec(normalized);
  if (!match || match.index !== 0) {
    return {
      hasFrontmatter: false,
      rawYaml: null,
      properties: {},
      body: normalized,
      lineOffset: 0,
    };
  }
  const rawYaml = match[1].slice(0, -1);
  const lines = match[1] ? rawYaml.split("\n") : [];
  const { fields, reserved } = fieldsOf(lines);
  return {
    hasFrontmatter: true,
    rawYaml,
    properties: Object.fromEntries(Array.from(fields, ([key, field]) => [key, field.value])),
    reservedKeys: [...reserved],
    body: normalized.slice(match[0].length),
    lineOffset: lines.length + 2,
  };
}

function formatYamlString(value: string): string {
  const needsQuotes =
    value === "" ||
    /^\s|\s$/.test(value) ||
    /^(?:true|false|null|~|-?(?:0|[1-9]\d*)(?:\.\d+)?)$/i.test(value) ||
    /[:#[\]{},&*!|>'"%@`\n]/.test(value) ||
    value.startsWith("-");
  if (!needsQuotes) return value;
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`;
}

export function serializeFrontmatter(properties: Record<string, FrontmatterValue>): string {
  const entries = Object.entries(properties);
  if (entries.length === 0) return "";

  const lines: string[] = ["---"];
  for (const [key, value] of entries) {
    if (Array.isArray(value)) {
      if (value.length === 0) {
        lines.push(`${key}: []`);
      } else {
        lines.push(`${key}:`);
        for (const item of value) {
          lines.push(`  - ${formatYamlString(String(item))}`);
        }
      }
    } else if (value === null) {
      lines.push(`${key}:`);
    } else if (typeof value === "boolean" || typeof value === "number") {
      lines.push(`${key}: ${String(value)}`);
    } else {
      lines.push(`${key}: ${formatYamlString(value)}`);
    }
  }
  lines.push("---");
  return `${lines.join("\n")}\n`;
}

export function updateFrontmatter(
  markdown: string,
  properties: Record<string, FrontmatterValue>,
): string {
  const split = splitFrontmatter(markdown);
  const newline = markdown.match(/\r?\n/)?.[0] ?? "\n";
  if (!split.hasFrontmatter)
    return serializeFrontmatter(properties).replaceAll("\n", newline) + markdown;

  const source = markdown.split(/\r?\n/);
  const yaml = source.slice(1, split.lineOffset - 1);
  const { fields, reserved } = fieldsOf(yaml);
  const edits = new Map<number, string[]>();
  const added: string[] = [];
  for (const [key, field] of fields) {
    if (
      Object.hasOwn(properties, key) &&
      JSON.stringify(properties[key]) === JSON.stringify(field.value)
    )
      continue;
    const replacement = Object.hasOwn(properties, key)
      ? serializeFrontmatter({ [key]: properties[key] })
          .split("\n")
          .slice(1, -2)
      : [];
    if (replacement.length) replacement[0] += field.comment;
    else if (field.comment) replacement.push(field.comment.trimStart());
    edits.set(field.line, replacement);
    for (const line of field.items) edits.set(line, []);
  }
  for (const [key, value] of Object.entries(properties)) {
    if (!fields.has(key) && !reserved.has(key))
      added.push(
        ...serializeFrontmatter({ [key]: value })
          .split("\n")
          .slice(1, -2),
      );
  }
  if (!added.length && !edits.size) return markdown;
  const body = source.slice(split.lineOffset).join(newline);
  const next = yaml.flatMap((line, i) => edits.get(i) ?? [line]).concat(added);
  if (!next.length) return body;
  return [source[0], ...next, ...source.slice(split.lineOffset - 1)].join(newline);
}
