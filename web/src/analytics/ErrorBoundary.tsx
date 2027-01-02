import React from "react";
import { isAnalyticsEnabled, trackException } from "./index";

interface ErrorBoundaryProps {
  children: React.ReactNode;
  onReload?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

export class AnalyticsErrorBoundary extends React.Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error): void {
    trackException(error, { area: "react_render" });
  }

  render() {
    if (this.state.hasError) {
      return (
        <main
          role="alert"
          style={{
            display: "grid",
            placeItems: "center",
            minHeight: "100vh",
            padding: "24px",
            textAlign: "center",
          }}
        >
          <div>
            <h1>页面无法显示</h1>
            <p>
              {isAnalyticsEnabled()
                ? "已记录异常信息（不包含笔记正文），刷新页面重试。"
                : "刷新页面重试。"}
            </p>
            <button
              type="button"
              className="mw-primary-btn"
              onClick={() => (this.props.onReload ?? (() => window.location.reload()))()}
            >
              刷新页面
            </button>
          </div>
        </main>
      );
    }
    return this.props.children;
  }
}
