import React from "react";
import ReactDOM from "react-dom/client";
import { initAnalytics } from "./analytics";
import { AnalyticsErrorBoundary } from "./analytics/ErrorBoundary";
import "./design-system/tokens.css";
import "./app.css";
import { App } from "./App";
import { DesktopServiceGate } from "./desktopServiceGate";

void initAnalytics(import.meta.env, { defer: true });

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <AnalyticsErrorBoundary>
      <DesktopServiceGate>
        <App />
      </DesktopServiceGate>
    </AnalyticsErrorBoundary>
  </React.StrictMode>,
);
