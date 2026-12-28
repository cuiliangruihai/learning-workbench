export interface OtdArea {
  width: number;
  height: number;
  x: number;
  y: number;
  rotation?: number;
}

export interface OtdDisplay {
  index: number;
  name: string;
  width: number;
  height: number;
  x: number;
  y: number;
}

export interface OtdDisplayPhysical {
  mmWidth: number;
  mmHeight: number;
  pxPerMm: number;
}

export interface OtdHostDisplay {
  x: number;
  y: number;
  width: number;
  height: number;
  mmWidth: number | null;
  mmHeight: number | null;
  pxPerMm: number | null;
  isMain: boolean;
}

export interface OtdStatus {
  supported: boolean;
  enabled: boolean;
  available: boolean;
  daemonRunning: boolean;
  backend?: "otd" | "native-bluetooth" | null;
  connectionMode?: "usb" | "bluetooth" | "disconnected" | null;
  tablet: string | null;
  outputMode: string | null;
  display: { width: number; height: number; x: number; y: number } | null;
  displays: OtdDisplay[];
  hostDisplays?: OtdHostDisplay[];
  screenOffset?: { x: number; y: number };
  tabletArea: OtdArea | null;
  baselineTabletArea?: OtdArea | null;
  displayPhysical: OtdDisplayPhysical | null;
  currentArea: OtdArea | null;
  baselineArea: OtdArea | null;
  locked: boolean;
  lockedArea: OtdArea | null;
  error: string | null;
}

export interface OtdRect {
  left: number;
  top: number;
  width: number;
  height: number;
  centerX: number;
  centerY: number;
}

export interface ViewportOriginSample {
  x: number;
  y: number;
  screenX: number;
  screenY: number;
}

export interface TabletLockAreaInput {
  left: number;
  top: number;
  width: number;
  height: number;
  clientId: string;
  tabletRotation?: 0 | 90 | 270;
  lockAspectRatio?: boolean;
}

export interface TabletRestoreInput {
  clientId?: string;
  force?: boolean;
}

/**
 * Port seam for local tablet-mapping hardware control.
 * Production uses the HTTP adapter (`tabletApi`); tests inject an in-memory adapter.
 */
export interface TabletDriverPort {
  getStatus(refresh?: boolean): Promise<OtdStatus>;
  lockArea(payload: TabletLockAreaInput): Promise<OtdStatus>;
  heartbeat(clientId: string): Promise<OtdStatus>;
  restore(payload?: TabletRestoreInput, keepalive?: boolean): Promise<OtdStatus>;
  restart(): Promise<OtdStatus>;
}
