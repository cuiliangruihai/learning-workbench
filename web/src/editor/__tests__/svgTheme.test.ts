import { describe, expect, it, vi } from "vitest";
import {
  adaptSvgForTheme,
  applyThemeReactiveSvg,
  isDarkRootTheme,
  isLocalAssetUrl,
  svgToDataUrl,
} from "../svgTheme";

describe("svgTheme", () => {
  it("strips or unwraps prefers-color-scheme: dark media blocks including nested braces", () => {
    const svg =
      "<svg><style>:root{--fg:#111}@media (prefers-color-scheme: dark){:root{--fg:#eee}.a{fill:#fff}}</style><path/></svg>";
    expect(adaptSvgForTheme(svg, false)).toBe("<svg><style>:root{--fg:#111}</style><path/></svg>");
    expect(adaptSvgForTheme(svg, true)).toBe(
      "<svg><style>:root{--fg:#111}:root{--fg:#eee}.a{fill:#fff}</style><path/></svg>",
    );

    // Unclosed media block is preserved without infinite looping.
    const malformed = "<svg>@media (prefers-color-scheme: dark){:root{--fg:#eee}</svg>";
    expect(adaptSvgForTheme(malformed, true)).toBe(malformed);
  });

  it("detects dark root class, encodes SVG data URLs, and recognizes local asset URLs", () => {
    document.documentElement.classList.remove("theme-dark");
    expect(isDarkRootTheme()).toBe(false);
    document.documentElement.classList.add("theme-dark");
    expect(isDarkRootTheme()).toBe(true);
    document.documentElement.classList.remove("theme-dark");

    expect(svgToDataUrl("<svg/>", false)).toBe("data:image/svg+xml;charset=utf-8,%3Csvg%2F%3E");
    expect(isLocalAssetUrl("asset://localhost/a.svg")).toBe(true);
    expect(isLocalAssetUrl("http://asset.localhost/a.svg")).toBe(true);
    expect(isLocalAssetUrl("https://asset.localhost/a.svg")).toBe(true);
    expect(isLocalAssetUrl("https://example.com/a.svg")).toBe(false);
  });

  it("fetches, caches, and applies theme-reactive local SVG assets while respecting cancellation", async () => {
    const darkSvg =
      "<svg><style>@media (prefers-color-scheme: dark){:root{--c:#fff}}</style></svg>";
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(darkSvg, { status: 200 }))
      .mockResolvedValueOnce(new Response("not-svg", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    // Non-local URL is ignored.
    const externalImg = document.createElement("img");
    applyThemeReactiveSvg(externalImg, "https://example.com/fig.svg", false);
    expect(fetchMock).not.toHaveBeenCalled();

    // Local URL fetches once, applies adapted data URL, and hits cache on theme toggle.
    const img = document.createElement("img");
    applyThemeReactiveSvg(img, "asset://localhost/curve-theme-test.svg", false);
    await vi.waitFor(() => {
      expect(img.src).toContain("data:image/svg+xml");
    });
    expect(img.dataset.svgOrigSrc).toBe("asset://localhost/curve-theme-test.svg");

    const img2 = document.createElement("img");
    applyThemeReactiveSvg(img2, "asset://localhost/curve-theme-test.svg", true);
    expect(img2.src).toContain(encodeURIComponent(":root{--c:#fff}"));
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Non-SVG or cancelled fetch does not overwrite img.src.
    const img3 = document.createElement("img");
    applyThemeReactiveSvg(img3, "asset://localhost/not-an-svg.svg", false, () => true);
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
    expect(img3.src).toBe("");
  });
});
