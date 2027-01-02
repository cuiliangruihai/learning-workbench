import { execFile, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createMacTabletMapper } from './mac-tablet-mapper.mjs';

const execFileAsync = promisify(execFile);
const root = fileURLToPath(new URL('../../', import.meta.url));

export const DEFAULT_OTD_CONSOLE_PATH =
  '/Applications/OpenTabletDriver.app/Contents/MacOS/OpenTabletDriver.Console';

const TABLET_ASPECT_EPSILON = 0.015;
const TABLET_MIN_ACTIVE_MM = 30;
const AREA_RE =
  /\[([0-9.]+)x([0-9.]+)@<(-?[0-9.]+),\s*(-?[0-9.]+)>:(-?[0-9.]+)°\]/;
const DISPLAY_RE =
  /^(\d+):\s*(.+?)\s*\(([0-9.]+)x([0-9.]+)@<(-?[0-9.]+),\s*(-?[0-9.]+)>\)/;

function parseArea(raw) {
  if (!raw) return null;
  const match = raw.match(AREA_RE);
  if (!match) return null;
  const area = {
    width: Number(match[1]),
    height: Number(match[2]),
    x: Number(match[3]),
    y: Number(match[4]),
    rotation: Number(match[5]),
  };
  return isValidArea(area) && Number.isFinite(area.rotation) ? area : null;
}

function normalizeRotation(rotation) {
  if (!Number.isFinite(rotation)) return 0;
  return ((Math.round(rotation) % 360) + 360) % 360;
}

function isValidArea(area) {
  return Boolean(
    area &&
    typeof area === 'object' &&
    Number.isFinite(area.width) &&
    Number.isFinite(area.height) &&
    Number.isFinite(area.x) &&
    Number.isFinite(area.y) &&
    area.width > 0 &&
    area.height > 0,
  );
}

function cloneArea(area) {
  if (!isValidArea(area)) return null;
  return {
    width: area.width,
    height: area.height,
    x: area.x,
    y: area.y,
    ...(Number.isFinite(area.rotation) ? { rotation: area.rotation } : {}),
  };
}

function tabletAreasClose(a, b, tolerance = 0.5) {
  if (!a || !b) return false;
  const rotA = normalizeRotation(a.rotation ?? 0);
  const rotB = normalizeRotation(b.rotation ?? 0);
  return areasClose(a, b, tolerance) && rotA === rotB;
}

export function computeRotatedTabletArea(baseTabletArea, rotation) {
  if (!isValidArea(baseTabletArea)) return null;
  const baseRot = normalizeRotation(baseTabletArea.rotation ?? 0);
  const baseRotated = baseRot % 180 === 90;
  const hwW = baseRotated ? baseTabletArea.height : baseTabletArea.width;
  const hwH = baseRotated ? baseTabletArea.width : baseTabletArea.height;
  const normRot = normalizeRotation(rotation);
  const wantRotated = normRot % 180 === 90;
  return {
    width: Math.round((wantRotated ? hwH : hwW) * 10) / 10,
    height: Math.round((wantRotated ? hwW : hwH) * 10) / 10,
    x: Math.round(baseTabletArea.x * 10) / 10,
    y: Math.round(baseTabletArea.y * 10) / 10,
    rotation: normRot,
  };
}

export function computeAspectMatchedTabletArea(
  baseTabletArea,
  rotation,
  displayArea,
) {
  const rotated = computeRotatedTabletArea(baseTabletArea, rotation ?? 0);
  if (!rotated) return null;
  if (
    !displayArea ||
    !Number.isFinite(displayArea.width) ||
    !Number.isFinite(displayArea.height) ||
    displayArea.width <= 0 ||
    displayArea.height <= 0
  ) {
    return rotated;
  }
  const targetRatio = displayArea.width / displayArea.height;
  const tabletRatio = rotated.width / rotated.height;
  if (
    Math.abs(targetRatio - tabletRatio) / tabletRatio <
    TABLET_ASPECT_EPSILON
  ) {
    return rotated;
  }
  let width = rotated.width;
  let height = rotated.height;
  if (targetRatio > tabletRatio) {
    height = Math.max(
      TABLET_MIN_ACTIVE_MM,
      Math.round((width / targetRatio) * 10) / 10,
    );
  } else {
    width = Math.max(
      TABLET_MIN_ACTIVE_MM,
      Math.round(height * targetRatio * 10) / 10,
    );
  }
  return {
    width,
    height,
    x: rotated.x,
    y: rotated.y,
    rotation: rotated.rotation,
  };
}

function areasClose(a, b, tolerance = 1) {
  if (!a || !b) return false;
  return (
    Math.abs(a.width - b.width) <= tolerance &&
    Math.abs(a.height - b.height) <= tolerance &&
    Math.abs(a.x - b.x) <= tolerance &&
    Math.abs(a.y - b.y) <= tolerance
  );
}

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

export function parseOtdSettings(output) {
  const profiles = [];
  const lines = String(output || '').split(/\r?\n/);
  let current = null;

  for (const line of lines) {
    const profileMatch = line.match(/^---\s*Profile for '(.+)'\s*---$/);
    if (profileMatch) {
      current = {
        tablet: profileMatch[1],
        outputMode: null,
        displayArea: null,
        tabletArea: null,
        clipping: null,
      };
      profiles.push(current);
      continue;
    }
    if (!current) continue;

    const modeMatch = line.match(/^Output Mode:\s*'(.+)'$/);
    if (modeMatch) {
      current.outputMode = modeMatch[1];
      continue;
    }
    const displayMatch = line.match(/^Display area:\s*(.+)$/);
    if (displayMatch) {
      current.displayArea = parseArea(displayMatch[1]);
      continue;
    }
    const tabletMatch = line.match(/^Tablet area:\s*(.+)$/);
    if (tabletMatch) {
      current.tabletArea = parseArea(tabletMatch[1]);
      continue;
    }
    const clipMatch = line.match(/^Area clipping:\s*(True|False)$/i);
    if (clipMatch) {
      current.clipping = clipMatch[1].toLowerCase() === 'true';
    }
  }

  const primary =
    profiles.find((p) =>
      String(p.outputMode || '')
        .toLowerCase()
        .includes('absolute'),
    ) ||
    profiles[0] ||
    null;

  return { profiles, primary };
}

export function parseOtdDisplays(output) {
  const displays = [];
  const lines = String(output || '').split(/\r?\n/);
  for (const line of lines) {
    const match = line.trim().match(DISPLAY_RE);
    if (!match) continue;
    displays.push({
      index: Number(match[1]),
      name: match[2].trim(),
      width: Number(match[3]),
      height: Number(match[4]),
      x: Number(match[5]),
      y: Number(match[6]),
    });
  }

  if (displays.length === 0) {
    return { displays, bounds: null };
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const d of displays) {
    minX = Math.min(minX, d.x);
    minY = Math.min(minY, d.y);
    maxX = Math.max(maxX, d.x + d.width);
    maxY = Math.max(maxY, d.y + d.height);
  }

  return {
    displays,
    bounds: {
      x: minX,
      y: minY,
      width: maxX - minX,
      height: maxY - minY,
    },
  };
}

export function clipAreaToBounds(rect, bounds) {
  if (!rect || typeof rect !== 'object') return null;
  const { left, top, width, height } = rect;
  if (
    !Number.isFinite(left) ||
    !Number.isFinite(top) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return null;
  }

  let rLeft = left;
  let rTop = top;
  let rRight = left + width;
  let rBottom = top + height;

  if (
    bounds &&
    Number.isFinite(bounds.x) &&
    Number.isFinite(bounds.y) &&
    Number.isFinite(bounds.width) &&
    Number.isFinite(bounds.height) &&
    bounds.width > 0 &&
    bounds.height > 0
  ) {
    rLeft = Math.max(bounds.x, rLeft);
    rTop = Math.max(bounds.y, rTop);
    rRight = Math.min(bounds.x + bounds.width, rRight);
    rBottom = Math.min(bounds.y + bounds.height, rBottom);
  }

  const roundedLeft = Math.round(rLeft);
  const roundedTop = Math.round(rTop);
  const roundedRight = Math.round(rRight);
  const roundedBottom = Math.round(rBottom);

  const clampedLeft = bounds ? Math.max(bounds.x, roundedLeft) : roundedLeft;
  const clampedTop = bounds ? Math.max(bounds.y, roundedTop) : roundedTop;
  const clampedRight = bounds
    ? Math.min(bounds.x + bounds.width, roundedRight)
    : roundedRight;
  const clampedBottom = bounds
    ? Math.min(bounds.y + bounds.height, roundedBottom)
    : roundedBottom;

  const outWidth = Math.round(clampedRight - clampedLeft);
  const outHeight = Math.round(clampedBottom - clampedTop);

  if (outWidth < 100 || outHeight < 60) return null;

  return {
    left: clampedLeft,
    top: clampedTop,
    width: outWidth,
    height: outHeight,
    x: Math.round(clampedLeft + outWidth / 2),
    y: Math.round(clampedTop + outHeight / 2),
  };
}

const OTD_LOG_TAIL_BYTES = 256 * 1024;

export function runOtdTailCommand(bin, args, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    const chunks = [];
    let totalBytes = 0;
    let settled = false;
    const finish = (error, out) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(out);
    };
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      finish(new Error(`${bin} ${args[0] || ''} timed out`));
    }, timeoutMs);
    timer.unref?.();
    child.stdout.on('data', (chunk) => {
      chunks.push(chunk);
      totalBytes += chunk.length;
      while (
        chunks.length > 1 &&
        totalBytes - chunks[0].length >= OTD_LOG_TAIL_BYTES
      ) {
        totalBytes -= chunks.shift().length;
      }
    });
    child.on('error', (error) => finish(error));
    child.on('close', (code) => {
      if (code !== 0) {
        finish(new Error(`${bin} exited with code ${code}`));
        return;
      }
      const buf = Buffer.concat(chunks, totalBytes);
      const tail =
        buf.length > OTD_LOG_TAIL_BYTES
          ? buf.subarray(buf.length - OTD_LOG_TAIL_BYTES)
          : buf;
      finish(null, tail.toString('utf8'));
    });
  });
}

async function defaultRunCommand(bin, args) {
  if (args[0] === 'getcurrentlog') {
    return runOtdTailCommand(bin, args, 3000);
  }
  const { stdout } = await execFileAsync(bin, args, {
    timeout: 3000,
    maxBuffer: 16 * 1024 * 1024,
    encoding: 'utf8',
    windowsHide: true,
  });
  return stdout;
}

function defaultRunCommandSync(bin, args) {
  return execFileSync(bin, args, {
    timeout: 2000,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

const ALL_DISPLAYS_JXA =
  'ObjC.import("CoreGraphics"); ObjC.import("AppKit"); const screens = $.NSScreen.screens; const mainId = $.CGMainDisplayID(); const out = []; for (let i = 0; i < screens.count; i++) { const sc = screens.objectAtIndex(i); const num = sc.deviceDescription.objectForKey("NSScreenNumber").unsignedIntValue; const b = $.CGDisplayBounds(num); const s = $.CGDisplayScreenSize(num); out.push({ x: b.origin.x, y: b.origin.y, width: b.size.width, height: b.size.height, mmWidth: s.width, mmHeight: s.height, pxPerMm: s.width > 0 ? b.size.width / s.width : 0, isMain: num === mainId }); } JSON.stringify(out);';

// Scan backwards from the end so multi-megabyte OTD logs stop in microseconds.
function scanLogLinesReverse(logOutput, visit) {
  const text = String(logOutput || '');
  let end = text.length;
  while (end > 0) {
    const nl = text.lastIndexOf('\n', end - 1);
    const line = text.slice(nl + 1, end).trim();
    end = nl;
    if (!line) continue;
    if (visit(line)) return;
  }
}

export function parseOtdTabletConnected(logOutput) {
  let state = null;
  scanLogLinesReverse(logOutput, (trimmed) => {
    const foundMatch = trimmed.match(
      /^\[Detect:(?:Info|1)\]\s+Found tablet '(.+)'$/,
    );
    if (foundMatch) {
      state = { detected: true, tablet: foundMatch[1] };
      return true;
    }
    if (
      /^\[Detect:(?:Info|1)\]\s+No tablets were detected\.$/.test(trimmed) ||
      /^\[Device:(?:Info|1)\]\s+Device disconnected\.$/.test(trimmed)
    ) {
      state = { detected: false, tablet: null };
      return true;
    }
    return false;
  });
  return state;
}

function hasOtdUsbOpenError(logOutput) {
  let usbError = false;
  scanLogLinesReverse(logOutput, (trimmed) => {
    if (
      /\[DeviceIOException:[^\]]*\]|Failed to open USB device:\s*0xE00002C5/i.test(
        trimmed,
      )
    ) {
      usbError = true;
      return true;
    }
    return /^\[Detect:(?:Info|1)\]\s+(?:Searching for tablets\.\.\.|Found tablet '.+')$/.test(
      trimmed,
    );
  });
  return usbError;
}

export function parseMacBluetoothTablet(ioregOutput) {
  const blocks = String(ioregOutput || '').split(/(?=\+-o )/);
  for (const block of blocks) {
    if (
      /Bluetooth/i.test(block) &&
      /"PrimaryUsagePage"\s*=\s*13\b/.test(block) &&
      /"PrimaryUsage"\s*=\s*2\b/.test(block)
    ) {
      const product = block.match(/"Product"\s*=\s*"([^"]+)"/)?.[1]?.trim();
      if (product) return product;
    }
  }
  return null;
}

export async function detectMacBluetoothTablet(runCommand = defaultRunCommand) {
  try {
    const out = await runCommand('ioreg', ['-r', '-c', 'IOHIDDevice', '-l']);
    return parseMacBluetoothTablet(out);
  } catch {
    return null;
  }
}

export function computeScreenOriginOffset(hostDisplays, otdBounds) {
  if (!Array.isArray(hostDisplays) || hostDisplays.length === 0) {
    return { x: 0, y: 0 };
  }
  let minX = Infinity;
  let minY = Infinity;
  for (const d of hostDisplays) {
    if (Number.isFinite(d?.x) && Number.isFinite(d?.y)) {
      minX = Math.min(minX, d.x);
      minY = Math.min(minY, d.y);
    }
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
    return { x: 0, y: 0 };
  }
  const otdX = Number.isFinite(otdBounds?.x) ? otdBounds.x : 0;
  const otdY = Number.isFinite(otdBounds?.y) ? otdBounds.y : 0;
  return {
    x: Math.round(otdX - minX),
    y: Math.round(otdY - minY),
  };
}

function sanitizeHostDisplay(raw) {
  const x = Number(raw?.x);
  const y = Number(raw?.y);
  const width = Number(raw?.width);
  const height = Number(raw?.height);
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return null;
  }
  const mmWidth = Number(raw?.mmWidth);
  const mmHeight = Number(raw?.mmHeight);
  const pxPerMm = Number(raw?.pxPerMm);
  const validPhys =
    Number.isFinite(mmWidth) &&
    Number.isFinite(mmHeight) &&
    Number.isFinite(pxPerMm) &&
    mmWidth > 50 &&
    mmHeight > 50 &&
    pxPerMm >= 1 &&
    pxPerMm <= 12;
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height),
    mmWidth: validPhys ? Math.round(mmWidth * 10) / 10 : null,
    mmHeight: validPhys ? Math.round(mmHeight * 10) / 10 : null,
    pxPerMm: validPhys ? Math.round(pxPerMm * 1000) / 1000 : null,
    isMain: Boolean(raw?.isMain),
  };
}

export async function measureMacDisplays(runCommand = defaultRunCommand) {
  try {
    const out = await runCommand('osascript', [
      '-l',
      'JavaScript',
      '-e',
      ALL_DISPLAYS_JXA,
    ]);
    const parsed = JSON.parse(String(out || '').trim());
    if (!Array.isArray(parsed)) return [];
    return parsed.map(sanitizeHostDisplay).filter(Boolean);
  } catch {
    return [];
  }
}

export function createOtdController(options = {}) {
  const enabled = Boolean(options.enabled);
  const consolePath =
    options.consolePath ||
    process.env.WORKBENCH_OTD_CONSOLE_PATH ||
    DEFAULT_OTD_CONSOLE_PATH;
  const baselineFile =
    options.baselineFile || path.resolve(root, 'work/otd-baseline.json');
  const leaseMs = Number.isFinite(options.leaseMs) ? options.leaseMs : 45_000;
  const watchdogMs = Number.isFinite(options.watchdogMs)
    ? options.watchdogMs
    : 10_000;
  const detectCooldownMs = Number.isFinite(options.detectCooldownMs)
    ? options.detectCooldownMs
    : 15_000;
  const displayCacheTtlMs = Number.isFinite(options.displayCacheTtlMs)
    ? options.displayCacheTtlMs
    : options.measureDisplays || options.measureDisplay
      ? 0
      : 30_000;
  const runCommand = options.runCommand || defaultRunCommand;
  const runCommandSync = options.runCommandSync || defaultRunCommandSync;
  const existsSync = options.existsSync || fs.existsSync;
  const now = options.now || Date.now;
  const measureDisplays =
    options.measureDisplays ||
    (options.measureDisplay
      ? null
      : process.platform === 'darwin'
        ? () => measureMacDisplays(runCommand)
        : async () => []);
  const measureDisplay = options.measureDisplay || null;
  const detectBluetoothTablet =
    options.detectBluetoothTablet ||
    (process.platform === 'darwin'
      ? () => detectMacBluetoothTablet(runCommand)
      : async () => null);
  const nativeMapper =
    options.nativeMapper !== undefined
      ? options.nativeMapper
      : process.platform === 'darwin'
        ? createMacTabletMapper()
        : null;
  const restartOtdProcess =
    options.restartOtdProcess ||
    (process.platform === 'darwin'
      ? async () => {
          await runCommand('pkill', ['-x', 'OpenTabletDriver.Daemon']).catch(
            () => '',
          );
          await runCommand('pkill', ['-x', 'OpenTabletDriver.UX.MacOS']).catch(
            () => '',
          );
          await new Promise((r) => setTimeout(r, 600));
          await runCommand('open', [
            '-a',
            '/Applications/OpenTabletDriver.app',
          ]);
          for (let i = 0; i < 12; i += 1) {
            await new Promise((r) => setTimeout(r, 400));
            try {
              await runCommand(consolePath, ['listdisplays']);
              break;
            } catch {
              // Daemon still starting up.
            }
          }
        }
      : null);

  let inspected = false;
  let available = false;
  let daemonRunning = false;
  let backend = null;
  let connectionMode = null;
  let tablet = null;
  let outputMode = null;
  let clipping = null;
  let display = null;
  let displays = [];
  let hostDisplays = [];
  let screenOffset = { x: 0, y: 0 };
  let tabletArea = null;
  let displayPhysical = null;
  let currentArea = null;
  let baselineArea = null;
  let baselineTablet = null;
  let baselineClipping = null;
  let baselineTabletArea = null;
  let tabletAreaModified = false;
  let locked = false;
  let nativeLocked = false;
  let lastNativeRotation = null;
  let lastNativeAspectLock = null;
  let lockedArea = null;
  let activeClientId = null;
  let leaseExpiresAt = null;
  let lastError = null;
  let lastDetectAt = -Infinity;
  let lastDisplayMeasureAt = -Infinity;

  let queueTail = Promise.resolve();
  let pendingLock = null;
  let watchdogTimer = null;

  function buildStatus() {
    if (!enabled) {
      return {
        supported: false,
        enabled: false,
        available: false,
        daemonRunning: false,
        backend: null,
        connectionMode: null,
        tablet: null,
        outputMode: null,
        display: null,
        displays: [],
        hostDisplays: [],
        screenOffset: { x: 0, y: 0 },
        tabletArea: null,
        displayPhysical: null,
        currentArea: null,
        baselineArea: null,
        locked: false,
        lockedArea: null,
        error: null,
      };
    }
    return {
      supported: true,
      enabled: true,
      available,
      daemonRunning,
      backend,
      connectionMode,
      tablet,
      outputMode,
      display,
      displays,
      hostDisplays,
      screenOffset,
      tabletArea,
      baselineTabletArea,
      displayPhysical,
      currentArea,
      baselineArea,
      locked,
      lockedArea,
      error: lastError,
    };
  }

  function writeBaseline() {
    if (!tablet || !baselineArea) return;
    try {
      const dir = path.dirname(baselineFile);
      fs.mkdirSync(dir, { recursive: true });
      const tmp = `${baselineFile}.${process.pid}.${now()}.tmp`;
      fs.writeFileSync(
        tmp,
        JSON.stringify(
          {
            locked: true,
            tablet,
            baselineArea,
            baselineClipping,
            ...(baselineTabletArea ? { baselineTabletArea } : {}),
            updatedAt: new Date(now()).toISOString(),
          },
          null,
          2,
        ),
        'utf8',
      );
      fs.renameSync(tmp, baselineFile);
    } catch {
      // Non-fatal if baseline file cannot be written.
    }
  }

  function removeBaseline() {
    try {
      if (fs.existsSync(baselineFile)) fs.unlinkSync(baselineFile);
    } catch {
      // Ignore cleanup errors.
    }
  }

  function readBaseline() {
    try {
      if (!fs.existsSync(baselineFile)) return null;
      const parsed = JSON.parse(fs.readFileSync(baselineFile, 'utf8'));
      if (
        parsed?.locked === true &&
        typeof parsed.tablet === 'string' &&
        parsed.tablet.trim() &&
        isValidArea(parsed.baselineArea)
      ) {
        return {
          tablet: parsed.tablet,
          baselineArea: cloneArea(parsed.baselineArea),
          baselineClipping: parsed.baselineClipping ?? null,
          baselineTabletArea: isValidArea(parsed.baselineTabletArea)
            ? cloneArea(parsed.baselineTabletArea)
            : null,
        };
      }
    } catch {
      // Corrupt baseline file ignored.
    }
    return null;
  }

  function stopWatchdog() {
    if (watchdogTimer !== null) {
      clearInterval(watchdogTimer);
      watchdogTimer = null;
    }
  }

  function startWatchdog() {
    if (watchdogTimer !== null || watchdogMs <= 0) return;
    watchdogTimer = setInterval(() => {
      if (!locked || leaseExpiresAt === null) {
        stopWatchdog();
        return;
      }
      if (now() >= leaseExpiresAt) {
        void restore({ force: true }).catch(() => {});
      }
    }, watchdogMs);
    watchdogTimer.unref?.();
  }

  function enqueue(task) {
    const run = queueTail.then(task, task);
    queueTail = run.catch(() => {});
    return run;
  }

  function cancelPendingLock(status) {
    if (!pendingLock) return;
    const dropped = pendingLock;
    pendingLock = null;
    for (const waiter of dropped.waiters) {
      waiter.resolve(status);
    }
  }

  function computeHostBounds() {
    if (hostDisplays.length > 0) {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const d of hostDisplays) {
        minX = Math.min(minX, d.x);
        minY = Math.min(minY, d.y);
        maxX = Math.max(maxX, d.x + d.width);
        maxY = Math.max(maxY, d.y + d.height);
      }
      return {
        x: minX,
        y: minY,
        width: maxX - minX,
        height: maxY - minY,
      };
    }
    if (display) {
      return {
        x: display.x - screenOffset.x,
        y: display.y - screenOffset.y,
        width: display.width,
        height: display.height,
      };
    }
    return null;
  }

  async function tryActivateBluetoothFallback(fallbackError) {
    const btProduct = await detectBluetoothTablet().catch(() => null);
    if (!btProduct) {
      backend = null;
      available = false;
      if (nativeLocked) {
        await nativeMapper?.unlock?.().catch(() => {});
        nativeLocked = false;
        lastNativeRotation = null;
      }
      locked = false;
      lockedArea = null;
      connectionMode = daemonRunning ? 'disconnected' : null;
      lastError = fallbackError;
      return buildStatus();
    }

    if (nativeMapper?.isSupported?.()) {
      backend = 'native-bluetooth';
      connectionMode = 'bluetooth';
      available = true;
      tablet = btProduct;
      outputMode = 'macOS 蓝牙映射';
      if (!tabletArea) {
        tabletArea = { width: 160, height: 100, x: 80, y: 50, rotation: 0 };
      }
      if (!display && hostDisplays.length > 0) {
        const hb = computeHostBounds();
        if (hb) {
          display = { x: 0, y: 0, width: hb.width, height: hb.height };
          screenOffset = computeScreenOriginOffset(hostDisplays, display);
        }
      }
      lastError = null;
      return buildStatus();
    }

    backend = null;
    available = false;
    locked = false;
    lockedArea = null;
    connectionMode = 'bluetooth';
    lastError = `检测到蓝牙连接的手绘板（${btProduct}），OpenTabletDriver 仅支持 USB 有线连接；请改用 USB 线连接以自动锁定区域`;
    return buildStatus();
  }

  async function refreshHostDisplays({ force = false } = {}) {
    if (
      !force &&
      displayCacheTtlMs > 0 &&
      hostDisplays.length > 0 &&
      now() - lastDisplayMeasureAt < displayCacheTtlMs
    ) {
      return;
    }
    const [measuredDisplays, legacyPhys] = await Promise.all([
      measureDisplays ? measureDisplays().catch(() => []) : Promise.resolve([]),
      measureDisplay
        ? measureDisplay().catch(() => null)
        : Promise.resolve(null),
    ]);
    hostDisplays = Array.isArray(measuredDisplays)
      ? measuredDisplays.map(sanitizeHostDisplay).filter(Boolean)
      : [];
    if (legacyPhys) {
      displayPhysical = legacyPhys;
    } else {
      const primaryHost =
        hostDisplays.find((d) => d.isMain && d.pxPerMm !== null) ||
        hostDisplays.find((d) => d.pxPerMm !== null) ||
        null;
      displayPhysical = primaryHost
        ? {
            mmWidth: primaryHost.mmWidth,
            mmHeight: primaryHost.mmHeight,
            pxPerMm: primaryHost.pxPerMm,
          }
        : null;
    }
    lastDisplayMeasureAt = now();
  }

  async function inspectLive({
    runDetect = false,
    forceDisplays = false,
  } = {}) {
    inspected = true;
    // Overlap macOS osascript display measurement (~485ms) with OTD Console probes.
    const hostDisplayPromise = refreshHostDisplays({ force: forceDisplays });

    if (!existsSync(consolePath)) {
      await hostDisplayPromise;
      daemonRunning = false;
      return tryActivateBluetoothFallback(
        '未找到 OpenTabletDriver.Console，请先安装 OpenTabletDriver.app',
      );
    }

    try {
      if (runDetect) {
        lastDetectAt = now();
        await runCommand(consolePath, ['detect']).catch(() => '');
      }
      const prevBounds = display;
      let [settingsOut, displaysOut, logOut] = await Promise.all([
        runCommand(consolePath, ['getallsettings']),
        runCommand(consolePath, ['listdisplays']),
        runCommand(consolePath, ['getcurrentlog']).catch(() => ''),
      ]);
      await hostDisplayPromise;

      daemonRunning = true;
      const parsedSettings = parseOtdSettings(settingsOut);
      const parsedDisplays = parseOtdDisplays(displaysOut);
      const boundsChanged =
        Boolean(prevBounds && parsedDisplays.bounds) &&
        !areasClose(prevBounds, parsedDisplays.bounds, 0);
      if (boundsChanged && !forceDisplays) {
        await refreshHostDisplays({ force: true });
      }
      displays = parsedDisplays.displays;
      display = parsedDisplays.bounds;
      screenOffset = computeScreenOriginOffset(hostDisplays, display);

      let connectionState = parseOtdTabletConnected(logOut);
      let primary =
        (connectionState?.tablet &&
          parsedSettings.profiles.find(
            (p) => p.tablet === connectionState.tablet,
          )) ||
        parsedSettings.primary;
      if (!primary || !primary.tablet) {
        tablet = null;
        outputMode = null;
        tabletArea = null;
        currentArea = null;
        return tryActivateBluetoothFallback(
          '未在 OpenTabletDriver 中找到数位板配置，请先连接并配置设备',
        );
      }

      if (
        connectionState?.detected === false &&
        !runDetect &&
        now() - lastDetectAt >= detectCooldownMs
      ) {
        lastDetectAt = now();
        await runCommand(consolePath, ['detect']).catch(() => '');
        logOut = await runCommand(consolePath, ['getcurrentlog']).catch(
          () => '',
        );
        connectionState = parseOtdTabletConnected(logOut);
        primary =
          (connectionState?.tablet &&
            parsedSettings.profiles.find(
              (p) => p.tablet === connectionState.tablet,
            )) ||
          primary;
      }

      tablet = primary.tablet;
      outputMode = primary.outputMode;
      clipping = primary.clipping;
      tabletArea = cloneArea(primary.tabletArea);
      currentArea = cloneArea(primary.displayArea);

      if (connectionState?.detected === false) {
        return tryActivateBluetoothFallback(
          hasOtdUsbOpenError(logOut)
            ? 'OpenTabletDriver 无法打开 USB 数位板（0xE00002C5），请重插设备或重启驱动'
            : 'OpenTabletDriver 未检测到已连接的数位板，请确认已用 USB 线连接并打开设备',
        );
      }

      if (nativeLocked) {
        await nativeMapper?.unlock?.().catch(() => {});
        nativeLocked = false;
        lastNativeRotation = null;
        clearLock();
      }
      backend = 'otd';
      connectionMode = 'usb';
      available = true;
      lastError = null;
      return buildStatus();
    } catch {
      await hostDisplayPromise;
      daemonRunning = false;
      return tryActivateBluetoothFallback(
        '未连接到 OpenTabletDriver 后台服务，请先打开 OpenTabletDriver.app',
      );
    }
  }

  async function applyLock(payload) {
    if (!enabled) {
      throw httpError(503, 'OpenTabletDriver 自动同步未启用');
    }

    const {
      left,
      top,
      width,
      height,
      clientId,
      tabletRotation,
      lockAspectRatio = false,
    } = payload || {};
    if (
      !Number.isFinite(left) ||
      !Number.isFinite(top) ||
      !Number.isFinite(width) ||
      !Number.isFinite(height)
    ) {
      throw httpError(400, '演草纸坐标无效');
    }

    const desiredRotation =
      tabletRotation === 0 || tabletRotation === 90 || tabletRotation === 270
        ? tabletRotation
        : undefined;

    // A failed first write can leave a recovery file without an active lease.
    // Restore it before measuring a new baseline, even on the same device.
    if (!locked && baselineArea) await applyRestore({ force: true });
    const wasUnlocked = !locked;
    if (wasUnlocked || !inspected || !available) {
      await inspectLive();
    }

    if (!available || !tablet) {
      throw httpError(
        503,
        lastError ||
          '未连接到 OpenTabletDriver 后台服务，请先打开 OpenTabletDriver.app',
      );
    }

    if (backend === 'native-bluetooth') {
      let hostBounds = computeHostBounds();
      let clippedCg = clipAreaToBounds(
        { left, top, width, height },
        hostBounds,
      );
      if (!clippedCg && !wasUnlocked) {
        await inspectLive();
        if (!available || backend !== 'native-bluetooth') {
          throw httpError(503, lastError || '蓝牙手绘板已断开，无法锁定区域');
        }
        hostBounds = computeHostBounds();
        clippedCg = clipAreaToBounds({ left, top, width, height }, hostBounds);
      }
      if (!clippedCg) {
        throw httpError(400, '演草纸可见区域过小，无法锁定手绘板映射');
      }

      const nextArea = {
        width: clippedCg.width,
        height: clippedCg.height,
        x: Math.round(clippedCg.x + screenOffset.x),
        y: Math.round(clippedCg.y + screenOffset.y),
      };
      const rot = desiredRotation ?? 0;
      const aspectLock = Boolean(lockAspectRatio);

      if (
        locked &&
        nativeLocked &&
        areasClose(lockedArea, nextArea, 1) &&
        lastNativeRotation === rot &&
        lastNativeAspectLock === aspectLock
      ) {
        if (clientId) activeClientId = clientId;
        leaseExpiresAt = now() + leaseMs;
        startWatchdog();
        return buildStatus();
      }

      try {
        await nativeMapper.lock({
          left: clippedCg.left,
          top: clippedCg.top,
          width: clippedCg.width,
          height: clippedCg.height,
          rotation: rot,
          lockAspectRatio: aspectLock,
        });
      } catch (error) {
        lastError =
          error instanceof Error && error.message
            ? error.message
            : '启动蓝牙手绘板区域映射失败，请检查辅助功能权限';
        throw httpError(502, lastError);
      }

      locked = true;
      nativeLocked = true;
      lastNativeRotation = rot;
      lastNativeAspectLock = aspectLock;
      lockedArea = nextArea;
      currentArea = nextArea;
      activeClientId = clientId || activeClientId;
      leaseExpiresAt = now() + leaseMs;
      lastError = null;
      startWatchdog();
      return buildStatus();
    }

    let clipped = clipAreaToBounds(
      {
        left: left + screenOffset.x,
        top: top + screenOffset.y,
        width,
        height,
      },
      display,
    );
    if (!clipped && !wasUnlocked) {
      // Display topology may have changed while locked; refresh bounds and offset once.
      await inspectLive();
      if (!available || !tablet) {
        throw httpError(
          503,
          lastError ||
            '未连接到 OpenTabletDriver 后台服务，请先打开 OpenTabletDriver.app',
        );
      }
      clipped = clipAreaToBounds(
        {
          left: left + screenOffset.x,
          top: top + screenOffset.y,
          width,
          height,
        },
        display,
      );
    }
    if (!clipped) {
      throw httpError(400, '演草纸可见区域过小，无法锁定手绘板映射');
    }

    const nextArea = {
      width: clipped.width,
      height: clipped.height,
      x: clipped.x,
      y: clipped.y,
    };

    const refTabletArea = isValidArea(baselineTabletArea)
      ? baselineTabletArea
      : cloneArea(tabletArea);
    const effectiveRot =
      typeof desiredRotation === 'number'
        ? desiredRotation
        : Number.isFinite(refTabletArea?.rotation)
          ? Math.round(refTabletArea.rotation)
          : 0;
    const desiredTabletArea = refTabletArea
      ? lockAspectRatio
        ? computeAspectMatchedTabletArea(refTabletArea, effectiveRot, nextArea)
        : typeof desiredRotation === 'number'
          ? computeRotatedTabletArea(refTabletArea, desiredRotation)
          : null
      : null;
    const needsTabletUpdate = Boolean(
      desiredTabletArea && !tabletAreasClose(tabletArea, desiredTabletArea),
    );

    if (locked && areasClose(lockedArea, nextArea, 1) && !needsTabletUpdate) {
      if (clientId) activeClientId = clientId;
      leaseExpiresAt = now() + leaseMs;
      startWatchdog();
      return buildStatus();
    }

    if (wasUnlocked) {
      if (!isValidArea(baselineArea)) {
        baselineArea =
          cloneArea(currentArea) ||
          (display
            ? {
                width: Math.round(display.width),
                height: Math.round(display.height),
                x: Math.round(display.x + display.width / 2),
                y: Math.round(display.y + display.height / 2),
              }
            : null);
      }
      if (!isValidArea(baselineTabletArea) && isValidArea(tabletArea)) {
        baselineTabletArea = cloneArea(tabletArea);
      }
      if (baselineArea) {
        baselineTablet = tablet;
        baselineClipping = clipping;
        writeBaseline();
      }
    }

    try {
      if (clipping === false) {
        await runCommand(consolePath, ['setenableclipping', tablet, 'true']);
        clipping = true;
      }
      if (needsTabletUpdate && desiredTabletArea) {
        await runCommand(consolePath, [
          'settabletarea',
          tablet,
          String(desiredTabletArea.width),
          String(desiredTabletArea.height),
          String(desiredTabletArea.x),
          String(desiredTabletArea.y),
          String(desiredTabletArea.rotation),
        ]);
        tabletArea = desiredTabletArea;
        tabletAreaModified = true;
      }
      await runCommand(consolePath, [
        'setdisplayarea',
        tablet,
        String(nextArea.width),
        String(nextArea.height),
        String(nextArea.x),
        String(nextArea.y),
      ]);
    } catch {
      // A rejected command may already have changed the device.
      if (baselineArea) await applyRestore({ force: true });
      lastError = '写入 OpenTabletDriver 映射区域失败，请确认驱动正在运行';
      throw httpError(502, lastError);
    }

    locked = true;
    lockedArea = nextArea;
    currentArea = nextArea;
    activeClientId = clientId || activeClientId;
    leaseExpiresAt = now() + leaseMs;
    lastError = null;
    startWatchdog();
    return buildStatus();
  }

  function restoreCommands(device, area, force = false) {
    const commands = [
      [
        'setdisplayarea',
        device,
        ...[area.width, area.height, area.x, area.y].map(String),
      ],
    ];
    const base = baselineTabletArea;
    if (
      base &&
      (tabletAreaModified || force || !tabletAreasClose(tabletArea, base))
    ) {
      commands.push([
        'settabletarea',
        device,
        ...[base.width, base.height, base.x, base.y, base.rotation ?? 0].map(
          String,
        ),
      ]);
    }
    if (baselineClipping === false)
      commands.push(['setenableclipping', device, 'false']);
    return commands;
  }

  function clearLock() {
    locked = false;
    lockedArea = null;
    activeClientId = null;
    leaseExpiresAt = null;
    stopWatchdog();
  }

  function finishRestore(area) {
    clearLock();
    currentArea = area;
    if (baselineTabletArea) tabletArea = baselineTabletArea;
    if (baselineClipping !== null) clipping = baselineClipping;
    tabletAreaModified = false;
    baselineTabletArea = null;
    baselineArea = null;
    baselineTablet = null;
    baselineClipping = null;
    lastError = null;
    removeBaseline();
  }

  async function applyRestore({ clientId, force = false } = {}) {
    if (!enabled) return buildStatus();

    if (!force && clientId && activeClientId && clientId !== activeClientId) {
      return buildStatus();
    }
    if (!locked && !baselineArea && !force) {
      return buildStatus();
    }

    if (nativeLocked || backend === 'native-bluetooth') {
      await nativeMapper?.unlock?.().catch(() => {});
      nativeLocked = false;
      lastNativeRotation = null;
      clearLock();
      if (backend === 'native-bluetooth' && !baselineArea) {
        return buildStatus();
      }
    }

    let targetTablet = baselineTablet ?? tablet;
    let targetArea = cloneArea(baselineArea);

    if ((!targetTablet || !targetArea) && force) {
      await inspectLive();
      targetTablet = tablet;
      if (!targetArea && display) {
        targetArea = {
          width: Math.round(display.width),
          height: Math.round(display.height),
          x: Math.round(display.x + display.width / 2),
          y: Math.round(display.y + display.height / 2),
        };
      }
    }

    if (!targetTablet || !targetArea) {
      clearLock();
      return buildStatus();
    }

    try {
      for (const command of restoreCommands(targetTablet, targetArea, force)) {
        await runCommand(consolePath, command);
      }
    } catch {
      lastError = '恢复 OpenTabletDriver 映射失败，请确认驱动正在运行';
      throw httpError(502, lastError);
    }

    finishRestore(targetArea);
    return buildStatus();
  }

  function getStatus({ refresh = false } = {}) {
    if (!enabled) return Promise.resolve(buildStatus());
    if (
      !refresh &&
      inspected &&
      available &&
      (backend !== 'native-bluetooth' || locked)
    ) {
      return Promise.resolve(buildStatus());
    }
    return enqueue(() =>
      inspectLive({ runDetect: refresh && !available, forceDisplays: refresh }),
    );
  }

  function lockArea(payload) {
    if (!enabled) {
      return Promise.reject(httpError(503, 'OpenTabletDriver 自动同步未启用'));
    }

    return new Promise((resolve, reject) => {
      if (pendingLock) {
        pendingLock.payload = payload;
        pendingLock.waiters.push({ resolve, reject });
        return;
      }

      const slot = {
        payload,
        waiters: [{ resolve, reject }],
      };
      pendingLock = slot;

      void enqueue(async () => {
        if (pendingLock !== slot) return;
        pendingLock = null;
        try {
          const status = await applyLock(slot.payload);
          for (const waiter of slot.waiters) waiter.resolve(status);
        } catch (error) {
          for (const waiter of slot.waiters) waiter.reject(error);
        }
      });
    });
  }

  function heartbeat({ clientId } = {}) {
    if (
      enabled &&
      locked &&
      (!activeClientId || !clientId || clientId === activeClientId)
    ) {
      leaseExpiresAt = now() + leaseMs;
    }
    return buildStatus();
  }

  function restore(opts = {}) {
    if (!enabled) return Promise.resolve(buildStatus());
    cancelPendingLock(buildStatus());
    return enqueue(async () => {
      cancelPendingLock(buildStatus());
      const status = await applyRestore(opts);
      cancelPendingLock(status);
      return status;
    }).catch((error) => {
      cancelPendingLock(buildStatus());
      throw error;
    });
  }

  function close() {
    stopWatchdog();
    cancelPendingLock(buildStatus());
    nativeMapper?.close?.();
    nativeLocked = false;
    lastNativeRotation = null;
    if (enabled && baselineTablet && baselineArea) {
      let failed = false;
      for (const command of restoreCommands(baselineTablet, baselineArea)) {
        try {
          runCommandSync(consolePath, command);
        } catch {
          // Attempt the remaining settings and leave the journal for startup.
          failed = true;
        }
      }
      if (!failed) finishRestore(baselineArea);
    }
  }

  // Crash recovery: heal any leftover lock from a previous process.
  if (enabled) {
    const recovered = readBaseline();
    if (recovered) {
      tablet = recovered.tablet;
      baselineTablet = recovered.tablet;
      baselineClipping = recovered.baselineClipping;
      baselineArea = recovered.baselineArea;
      baselineTabletArea = recovered.baselineTabletArea;
      tabletAreaModified = Boolean(recovered.baselineTabletArea);
      locked = true;
      void restore({ force: true }).catch(() => {});
    }
  }

  function restartDaemon() {
    if (!enabled) {
      return Promise.reject(httpError(503, 'OpenTabletDriver 自动同步未启用'));
    }
    if (!restartOtdProcess || !existsSync(consolePath)) {
      return Promise.reject(
        httpError(503, '当前环境未安装 OpenTabletDriver.app，无法自动重启驱动'),
      );
    }
    cancelPendingLock(buildStatus());
    return enqueue(async () => {
      // The daemon may already be offline. Keep its baseline until it responds.
      if (locked || baselineArea) await applyRestore().catch(() => {});
      try {
        await restartOtdProcess();
      } catch {
        lastError = '重启 OpenTabletDriver 失败，请手动退出后重新打开';
        throw httpError(502, lastError);
      }
      if (baselineArea) await applyRestore({ force: true });
      return inspectLive({ runDetect: true });
    });
  }

  return {
    getStatus,
    lockArea,
    heartbeat,
    restore,
    restartDaemon,
    close,
  };
}
