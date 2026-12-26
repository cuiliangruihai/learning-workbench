import { sanitizeCustomProperties } from "./privacy";
import {
  ANALYTICS_SCHEMA_VERSION,
  getViewportBucket,
  type AnalyticsEventMap,
  type AnalyticsEventName,
  type ViewportBucket,
} from "./taxonomy";

export const TRAJECTORY_BUFFER_LIMIT = 200;

export interface TrajectoryEventRecord {
  seq: number;
  timestamp: number;
  event: AnalyticsEventName;
  properties: Record<string, unknown>;
}

const VALID_VIEWPORT_BUCKETS = new Set<ViewportBucket>(["compact", "tablet", "desktop"]);

let traceSeq = 0;
const trajectoryBuffer: TrajectoryEventRecord[] = [];

function resolveViewportBucketProperty(raw: unknown): ViewportBucket {
  if (typeof raw === "string" && VALID_VIEWPORT_BUCKETS.has(raw as ViewportBucket)) {
    return raw as ViewportBucket;
  }
  return getViewportBucket();
}

export function recordTrajectoryEvent<E extends AnalyticsEventName>(
  event: E,
  properties: AnalyticsEventMap[E],
): TrajectoryEventRecord {
  const sanitized = sanitizeCustomProperties(properties as Record<string, unknown>);
  const nextSeq = ++traceSeq;

  const enriched: Record<string, unknown> = {
    ...sanitized,
    viewport_bucket: resolveViewportBucketProperty(sanitized.viewport_bucket),
    schema_version: ANALYTICS_SCHEMA_VERSION,
    trace_seq: nextSeq,
  };

  const record: TrajectoryEventRecord = {
    seq: nextSeq,
    timestamp: Date.now(),
    event,
    properties: enriched,
  };

  trajectoryBuffer.push(record);
  if (trajectoryBuffer.length > TRAJECTORY_BUFFER_LIMIT) {
    trajectoryBuffer.splice(0, trajectoryBuffer.length - TRAJECTORY_BUFFER_LIMIT);
  }

  return record;
}

export function getRecentTrajectory(limit?: number): TrajectoryEventRecord[] {
  const slice =
    limit === undefined
      ? trajectoryBuffer
      : limit <= 0
        ? []
        : trajectoryBuffer.slice(-Math.floor(limit));
  return slice.map((entry) => ({
    ...entry,
    properties: { ...entry.properties },
  }));
}

export function clearTrajectoryForTest(): void {
  traceSeq = 0;
  trajectoryBuffer.length = 0;
}
