const SVG_RAW_CACHE = new Map<string, string>();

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

/**
 * Fetches an SVG asset URL once, caches raw text, and applies the adapted theme data URL
 * to `img` whenever the root theme toggles between light and dark.
 */
export function applyThemeReactiveSvg(
  img: HTMLImageElement,
  origSrc: string,
  isDark: boolean,
  isCancelled?: () => boolean,
): void {
  if (!origSrc || !isLocalAssetUrl(origSrc)) return;
  img.dataset.svgOrigSrc = origSrc;
  const cached = SVG_RAW_CACHE.get(origSrc);
  if (cached) {
    img.src = svgToDataUrl(cached, isDark);
    return;
  }
  fetch(origSrc)
    .then((res) => (res.ok ? res.text() : null))
    .then((text) => {
      if (isCancelled?.() || !text || !text.includes("<svg")) return;
      SVG_RAW_CACHE.set(origSrc, text);
      if (/@media\s*\(\s*prefers-color-scheme\s*:\s*dark/i.test(text)) {
        img.src = svgToDataUrl(text, isDarkRootTheme());
      }
    })
    .catch(() => {});
}
