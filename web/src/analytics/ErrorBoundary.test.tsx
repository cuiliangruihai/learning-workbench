import posthog from "posthog-js/no-external";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { AnalyticsErrorBoundary } from "./ErrorBoundary";
import { initAnalytics, resetAnalyticsForTest } from "./index";

function ThrowingChild({ shouldThrow }: { shouldThrow: boolean }) {
  if (shouldThrow) throw new Error("boom at /Users/reha/vault/secret.md");
  return <div data-testid="healthy-child">ok</div>;
}

afterEach(() => {
  resetAnalyticsForTest();
});

describe("AnalyticsErrorBoundary", () => {
  it("renders children normally when no render error occurs", () => {
    render(
      <AnalyticsErrorBoundary>
        <ThrowingChild shouldThrow={false} />
      </AnalyticsErrorBoundary>,
    );
    expect(screen.getByTestId("healthy-child")).toHaveTextContent("ok");
  });

  it("renders fallback alert without telemetry note when analytics is disabled and reloads on click", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const reload = vi.fn();
    const originalLocation = window.location;
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...originalLocation, reload },
    });

    try {
      render(
        <AnalyticsErrorBoundary>
          <ThrowingChild shouldThrow />
        </AnalyticsErrorBoundary>,
      );

      const alert = screen.getByRole("alert");
      expect(alert).toHaveTextContent("页面发生错误");
      expect(alert).toHaveTextContent("请刷新页面重试。");
      expect(alert).not.toHaveTextContent("已记录异常信息");

      fireEvent.click(screen.getByRole("button", { name: "刷新页面" }));
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(window, "location", {
        configurable: true,
        value: originalLocation,
      });
    }
  });

  it("reports redacted exception and shows telemetry notice when analytics is enabled", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(posthog, "init").mockImplementation(() => posthog);
    vi.spyOn(posthog, "register").mockImplementation(() => {});
    const captureException = vi
      .spyOn(posthog, "captureException")
      .mockImplementation(() => undefined);

    await initAnalytics({
      MODE: "production",
      VITE_PUBLIC_POSTHOG_KEY: "phc_boundary_test",
    });

    render(
      <AnalyticsErrorBoundary>
        <ThrowingChild shouldThrow />
      </AnalyticsErrorBoundary>,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("已记录异常信息（不包含笔记正文）");
    expect(captureException).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ area: "react_render" }),
    );
  });
});
