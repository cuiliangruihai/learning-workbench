import katex from "katex";
import "katex/dist/katex.min.css";
import { marked } from "marked";
import { serviceOrigin } from "@/contracts/serviceOrigin";

marked.setOptions({
  gfm: true,
  breaks: true,
});

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function encodeAssetPath(rawPath: string): string {
  return rawPath
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
}

/**
 * Resolves a vault-relative, `/vault-assets/...`, or external URL cleanly.
 */
export function resolvePracticeAssetUrl(rawOrAssetPath: string): string {
  const trimmed = rawOrAssetPath.trim();
  if (/^(https?:|data:|blob:)/i.test(trimmed)) {
    return trimmed;
  }
  if (trimmed.startsWith("/vault-assets/")) {
    return `${serviceOrigin}${trimmed}`;
  }
  return `${serviceOrigin}/vault-assets/${encodeAssetPath(trimmed.replace(/^\.\//, ""))}`;
}

interface ParsedMediaModifiers {
  alt: string;
  align: "left" | "right" | null;
  widthStyle: string;
}

/**
 * Parses Obsidian pipe modifiers such as `caption|right|45%`, `45%`, or `320`.
 */
function parseMediaModifiers(parts: string[], fallbackAlt: string): ParsedMediaModifiers {
  const remaining = [...parts];
  let align: "left" | "right" | null = null;
  let widthStyle = "";

  while (remaining.length > 0) {
    const tail = remaining[remaining.length - 1].trim();
    const lower = tail.toLowerCase();
    const pctMatch = /^(\d{1,3})%$/.exec(tail);
    const pxMatch = /^(\d{2,4})(?:x\d+)?$/.exec(tail);

    if (pctMatch && Number(pctMatch[1]) >= 10 && Number(pctMatch[1]) <= 100 && !widthStyle) {
      widthStyle = `width: ${Number(pctMatch[1])}%; max-width: 100%;`;
      remaining.pop();
    } else if (pxMatch && Number(pxMatch[1]) >= 20 && Number(pxMatch[1]) <= 2400 && !widthStyle) {
      widthStyle = `width: ${Number(pxMatch[1])}px; max-width: 100%;`;
      remaining.pop();
    } else if ((lower === "right" || lower === "float-right") && !align) {
      align = "right";
      remaining.pop();
    } else if ((lower === "left" || lower === "float-left") && !align) {
      align = "left";
      remaining.pop();
    } else {
      break;
    }
  }

  const caption = remaining
    .map((s) => s.trim())
    .filter(Boolean)
    .join(" | ");

  return {
    alt: caption || fallbackAlt,
    align,
    widthStyle,
  };
}

function buildEmbedImageHtml(rawUrl: string, modifierParts: string[], fallbackAlt: string): string {
  const url = escapeHtml(resolvePracticeAssetUrl(rawUrl));
  const { alt, align, widthStyle } = parseMediaModifiers(modifierParts, fallbackAlt);
  const classes = ["pw-embed-img"];
  if (align === "right") classes.push("is-float-right");
  else if (align === "left") classes.push("is-float-left");
  const styleAttr = widthStyle ? ` style="${widthStyle}"` : "";
  return `<img class="${classes.join(" ")}" src="${url}" alt="${escapeHtml(alt)}"${styleAttr} loading="lazy" />`;
}

function renderKatexSafe(expr: string, displayMode: boolean): string {
  try {
    const rendered = katex.renderToString(expr.trim(), {
      displayMode,
      throwOnError: false,
    });
    return displayMode
      ? `<div class="pw-math-block">${rendered}</div>`
      : `<span class="pw-math-inline">${rendered}</span>`;
  } catch {
    return displayMode ? `<pre>${escapeHtml(expr)}</pre>` : `<code>${escapeHtml(expr)}</code>`;
  }
}

const MARKDOWN_RENDER_CACHE_LIMIT = 256;
const markdownRenderCache = new Map<string, string>();

/**
 * Renders Markdown with KaTeX display/inline math, Obsidian audio/image embeds
 * (including `![caption|right|45%](...)` and `![[asset.svg|45%]]`), and clickable [[wiki]] links.
 */
export function renderMarkdown(source: string): string {
  if (!source) return "";

  const cached = markdownRenderCache.get(source);
  if (cached !== undefined) {
    markdownRenderCache.delete(source);
    markdownRenderCache.set(source, cached);
    return cached;
  }

  const placeholders: string[] = [];
  const hold = (html: string): string => {
    const idx = placeholders.length;
    placeholders.push(html);
    return `@@PW_TOKEN_${idx}@@`;
  };

  let text = source;

  // 1. Protect fenced code blocks before processing media, math, or wikilinks.
  const codeBlocks: string[] = [];
  text = text.replace(/```([\w-]*)\n([\s\S]*?)```/g, (_m, lang, code) => {
    const idx = codeBlocks.length;
    const langLabel = lang ? `<span class="pw-code-lang">${escapeHtml(lang)}</span>` : "";
    codeBlocks.push(
      `<div class="pw-code-block">${langLabel}<pre><code>${escapeHtml(code.replace(/\n$/, ""))}</code></pre></div>`,
    );
    return `@@PW_CODE_${idx}@@`;
  });

  // 2. Protect inline code spans.
  const inlineCodes: string[] = [];
  text = text.replace(/`([^`\n]+)`/g, (_m, code) => {
    const idx = inlineCodes.length;
    inlineCodes.push(`<code>${escapeHtml(code)}</code>`);
    return `@@PW_ICODE_${idx}@@`;
  });

  // 3. Obsidian media embeds ![[...]] (parsed before math so `$` inside captions/filenames never breaks)
  text = text.replace(/!\[\[([^\]]+)\]\]/g, (_m, inner) => {
    const parts = inner.split("|");
    const target = (parts[0] || "").trim();
    const cleanTarget = target.split("#")[0].split("?")[0];
    if (/\.(mp3|wav|m4a|ogg|flac|aac)$/i.test(cleanTarget)) {
      const url = escapeHtml(resolvePracticeAssetUrl(target));
      return hold(`<audio class="pw-audio" controls preload="metadata" src="${url}"></audio>`);
    }
    if (/\.(png|jpe?g|webp|gif|svg|avif|bmp)$/i.test(cleanTarget)) {
      return hold(buildEmbedImageHtml(target, parts.slice(1), target));
    }
    return hold(`<span class="pw-embed-chip">${escapeHtml(target)}</span>`);
  });

  // 4. Standard Markdown images (including Obsidian sizing pipes ![caption|right|45%](url))
  text = text.replace(
    /!\[([^\]]*)\]\(((?:[^()\n]|\([^()\n]*\))+)\)/g,
    (_m, rawAlt: string, rawUrl: string) => {
      const url = rawUrl.trim();
      if (!url || /^javascript:/i.test(url)) return "";
      const parts = rawAlt ? rawAlt.split("|") : [];
      return hold(buildEmbedImageHtml(url, parts, ""));
    },
  );

  // 5. Display math $$...$$ and \[...\]
  text = text.replace(/(?<!\\)\$\$([\s\S]+?)(?<!\\)\$\$/g, (_m, expr) => {
    return hold(renderKatexSafe(expr, true));
  });
  text = text.replace(/\\\[([\s\S]+?)\\\]/g, (_m, expr) => {
    return hold(renderKatexSafe(expr, true));
  });

  // 6. Inline math $...$ and \(...\)
  text = text.replace(/(?<!\\)\$([^$\n]+?)(?<!\\)\$/g, (_m, expr) => {
    return hold(renderKatexSafe(expr, false));
  });
  text = text.replace(/\\\(([^\n]+?)\\\)/g, (_m, expr) => {
    return hold(renderKatexSafe(expr, false));
  });

  // 7. Wikilinks [[target|alias]]
  text = text.replace(/(?<!!)\[\[([^\]]+)\]\]/g, (_m, inner) => {
    const [rawTarget, rawAlias] = inner.split("|");
    const target = rawTarget
      .split("#")[0]
      .replace(/^knowledge\//, "")
      .trim();
    const label = (rawAlias || target).trim();
    return hold(
      `<button type="button" class="pw-wiki-link" data-wiki-link="${escapeHtml(target)}">${escapeHtml(label)}</button>`,
    );
  });

  // 8. Parse Markdown
  let html = marked.parse(text, { async: false }) as string;

  // 8b. Style Obsidian callouts: <blockquote><p>[!info] Title<br>...
  html = html.replace(
    /<blockquote>\s*<p>\[!([a-zA-Z0-9_-]+)\][+-]?\s*([^\n<]*)(?:<br\s*\/?>)?([\s\S]*?)<\/blockquote>/gi,
    (_m, kind, title, rest) => {
      const k = String(kind).toLowerCase();
      const label = (title || k).trim();
      return `<div class="pw-callout is-${escapeHtml(k)}"><div class="pw-callout-title">${escapeHtml(label)}</div><div class="pw-callout-body"><p>${rest}</div></div>`;
    },
  );

  // 9. Restore placeholders
  html = html.replace(/@@PW_TOKEN_(\d+)@@/g, (_m, idx) => placeholders[Number(idx)] ?? "");
  html = html.replace(/@@PW_ICODE_(\d+)@@/g, (_m, idx) => inlineCodes[Number(idx)] ?? "");
  html = html.replace(/@@PW_CODE_(\d+)@@/g, (_m, idx) => codeBlocks[Number(idx)] ?? "");

  // Strip script tags defensively
  html = html.replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, "");

  if (markdownRenderCache.size >= MARKDOWN_RENDER_CACHE_LIMIT) {
    const oldest = markdownRenderCache.keys().next().value;
    if (oldest !== undefined) markdownRenderCache.delete(oldest);
  }
  markdownRenderCache.set(source, html);

  return html;
}
