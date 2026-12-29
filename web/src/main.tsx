import React from "react";
import ReactDOM from "react-dom/client";
import { initAnalytics } from "./analytics";
import { AnalyticsErrorBoundary } from "./analytics/ErrorBoundary";
import "./design-system/tokens.css";
import "./app.css";
import { App } from "./App";

void initAnalytics(import.meta.env, { defer: true });

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <AnalyticsErrorBoundary>
      <App />
    </AnalyticsErrorBoundary>
  </React.StrictMode>,
);
