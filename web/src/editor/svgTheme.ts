// Bound both small static-image markers and the total retained UTF-16 source.
const MAX_SVG_ENTRIES = 64;
const MAX_SVG_CHARS = 1024 * 1024;
const svgSources = new Map<string, string>();
const pendingReads = new Map<string, Promise<string | null>>();
let cachedChars = 0;

function rememberSvg(url: string, source: string) {
  const size = url.length + source.length;
  if (size > MAX_SVG_CHARS) return;
  while (svgSources.size >= MAX_SVG_ENTRIES || cachedChars + size > MAX_SVG_CHARS) {
    const oldest = svgSources.entries().next().value;
    if (!oldest) break;
    svgSources.delete(oldest[0]);
    cachedChars -= oldest[0].length + oldest[1].length;
  }
  svgSources.set(url, source);
  cachedChars += size;
}

function readSvg(url: string) {
  const pending = pendingReads.get(url);
  if (pending) return pending;
  const read = fetch(url)
    .then((res) => (res.ok ? res.text() : null))
    .then((text) => {
      if (!text?.includes("<svg")) return null;
      // A static drawing only needs a marker. Leave its original src alone.
      const source = /@media\s*\(\s*prefers-color-scheme\s*:\s*dark/i.test(text) ? text : "";
      rememberSvg(url, source);
      return source;
    })
    .finally(() => pendingReads.delete(url));
  pendingReads.set(url, read);
  return read;
}

export function adaptSvgForTheme(svgText: string, isDark: boolean): string {
  const re = /@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)\s*\{/gi;
  let out = "";
  let pos = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(svgText)) !== null) {
    out += svgText.slice(pos, match.index);
    const innerStart = match.index + match[0].length;
    let depth = 1;
    let idx = innerStart;
    while (idx < svgText.length && depth > 0) {
      if (svgText[idx] === "{") depth++;
      else if (svgText[idx] === "}") depth--;
      idx++;
    }
    if (depth === 0) {
      if (isDark) {
        out += svgText.slice(innerStart, idx - 1);
      }
      pos = idx;
      re.lastIndex = idx;
    } else {
      out += svgText.slice(match.index);
      return out;
    }
  }
  out += svgText.slice(pos);
  return out;
}

export function isDarkRootTheme(): boolean {
  if (typeof document === "undefined") return false;
  return document.documentElement.classList.contains("theme-dark");
}

export function svgToDataUrl(svgText: string, isDark: boolean): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(adaptSvgForTheme(svgText, isDark))}`;
}

export function isLocalAssetUrl(url: string): boolean {
  return (
    url.startsWith("asset:") || url.startsWith("http://asset.") || url.startsWith("https://asset.")
  );
}

export function applyThemeReactiveSvg(
  img: HTMLImageElement,
  origSrc: string,
  isDark: boolean,
  isCancelled?: () => boolean,
): void | Promise<void> {
  if (!origSrc || !isLocalAssetUrl(origSrc)) return;
  img.dataset.svgOrigSrc = origSrc;
  const cached = svgSources.get(origSrc);
  if (cached !== undefined) {
    svgSources.delete(origSrc);
    svgSources.set(origSrc, cached);
    if (cached && !isCancelled?.()) img.src = svgToDataUrl(cached, isDark);
    return;
  }
  return readSvg(origSrc)
    .then((text) => {
      if (!text || isCancelled?.() || img.dataset.svgOrigSrc !== origSrc) return;
      img.src = svgToDataUrl(text, isDarkRootTheme());
    })
    .catch(() => {});
}
