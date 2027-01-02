import { serviceOrigin } from "@/contracts/serviceOrigin";
import type { DataSourceMode } from "@/practice/types";
import type { InsightsSnapshot, SignalDiagnosticsSnapshot } from "./types";

function isValidInsightsPayload(raw: unknown): raw is InsightsSnapshot {
  if (!raw || typeof raw !== "object") return false;
  const obj = raw as Record<string, unknown>;
  const cards = obj.cardsSummary as Record<string, unknown> | undefined;
  const eng = obj.englishProgress as Record<string, unknown> | undefined;
  const forecast14 = obj.forecast14dTotals as Record<string, unknown> | undefined;
  return Boolean(
    cards &&
    typeof cards.totalCards === "number" &&
    Array.isArray(obj.deckProgress) &&
    eng &&
    Array.isArray(eng.skills) &&
    Array.isArray(obj.forecast7d) &&
    forecast14 &&
    typeof forecast14.cardsDue === "number" &&
    Array.isArray(obj.englishMistakeCauses) &&
    Array.isArray(obj.cardMistakeByDeck),
  );
}

function isValidSignalsPayload(raw: unknown): raw is SignalDiagnosticsSnapshot {
  if (!raw || typeof raw !== "object") return false;
  const obj = raw as Record<string, unknown>;
  return Boolean(
    typeof obj.totalAttempts === "number" &&
    typeof obj.totalMistakes === "number" &&
    Array.isArray(obj.mistakeReasons) &&
    Array.isArray(obj.weakKnowledgeLinks) &&
    Array.isArray(obj.signalClusters) &&
    obj.transferMetrics &&
    typeof obj.transferMetrics === "object" &&
    Array.isArray(obj.deckWeaknesses),
  );
}

export async function fetchLiveInsights(
  source: DataSourceMode,
  signal?: AbortSignal,
): Promise<InsightsSnapshot | null> {
  try {
    const res = await fetch(
      `${serviceOrigin}/api/practice/insights?${new URLSearchParams({ source })}`,
      { signal },
    );
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    return isValidInsightsPayload(data) ? data : null;
  } catch {
    return null;
  }
}

export async function fetchLiveSignals(
  source: DataSourceMode,
  signal?: AbortSignal,
): Promise<SignalDiagnosticsSnapshot | null> {
  try {
    const res = await fetch(
      `${serviceOrigin}/api/practice/signals?${new URLSearchParams({ source })}`,
      { signal },
    );
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    return isValidSignalsPayload(data) ? data : null;
  } catch {
    return null;
  }
}
