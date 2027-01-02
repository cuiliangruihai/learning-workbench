// Regenerate the checked-in icons on macOS with librsvg (brew install librsvg).
// Normal app builds only copy the results and need no SVG renderer.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs, promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const STAMP_VERSION = 1;
const SIZES = [16, 32, 128, 256, 512];
const SCALES = [1, 2];

const ICONS = [
  { source: 'src-tauri/icons/icon', png128: 'src-tauri/icons/icon.png' },
  { source: 'apps/quick-ink/macos/AppIcon' },
  { source: 'apps/markdown/macos/AppIcon' },
];

function hashFile(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function readStamp(stampPath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(stampPath, 'utf8'));
    if (parsed?.version === STAMP_VERSION && parsed.entries) return parsed;
  } catch {
    // Missing or unreadable stamp triggers a clean rebuild.
  }
  return { version: STAMP_VERSION, entries: {} };
}

function iconInputHash(root, icon, scriptHash) {
  const hash = createHash('sha256')
    .update(`icons-v${STAMP_VERSION}\0${scriptHash}\0${icon.source}\0`)
    .update(fs.readFileSync(path.join(root, icon.source + '.svg')));
  return hash.digest('hex');
}

function iconOutputsHash(root, icon) {
  const outputs = [
    icon.source + '.icns',
    ...(icon.png128 ? [icon.png128] : []),
  ];
  const hash = createHash('sha256');
  for (const rel of outputs) {
    const abs = path.join(root, rel);
    if (!fs.existsSync(abs)) return null;
    hash.update(`\0${rel}\0`).update(fs.readFileSync(abs));
  }
  return hash.digest('hex');
}

async function renderIcon(root, temp, icon, run) {
  const base = path.join(root, icon.source);
  const work = fs.mkdtempSync(path.join(temp, 'icon-'));
  const set = path.join(work, 'AppIcon.iconset');
  fs.mkdirSync(set, { recursive: true });
  const master = path.join(work, 'master.png');
  await run('rsvg-convert', ['-w', '1024', '-o', master, base + '.svg']);
  const jobs = [];
  for (const size of SIZES) {
    for (const scale of SCALES) {
      const suffix = scale === 2 ? '@2x' : '';
      const png = path.join(set, `icon_${size}x${size}${suffix}.png`);
      const pixels = String(size * scale);
      jobs.push(run('sips', ['-z', pixels, pixels, master, '--out', png]));
    }
  }
  await Promise.all(jobs);
  await run('iconutil', ['-c', 'icns', set, '-o', base + '.icns']);
  if (icon.png128) {
    fs.copyFileSync(
      path.join(set, 'icon_128x128.png'),
      path.join(root, icon.png128),
    );
  }
}

export async function buildAppIcons(
  root,
  {
    force = process.env.WORKBENCH_FORCE_BUILD === '1',
    run = execFileAsync,
  } = {},
) {
  const stampPath = path.join(
    root,
    'node_modules/.cache/workbench/icons.stamp.json',
  );
  const scriptHash = hashFile(import.meta.filename);
  const stamp = readStamp(stampPath);
  const pending = [];
  const nextEntries = { ...stamp.entries };

  for (const icon of ICONS) {
    const input = iconInputHash(root, icon, scriptHash);
    const prev = stamp.entries[icon.source];
    const currentOut =
      !force && prev?.input === input ? iconOutputsHash(root, icon) : null;
    if (currentOut && prev?.outputs === currentOut) continue;
    pending.push({ icon, input });
  }

  if (!pending.length) return { rebuilt: [] };

  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-icons-'));
  try {
    await Promise.all(
      pending.map(async ({ icon, input }) => {
        await renderIcon(root, temp, icon, run);
        nextEntries[icon.source] = {
          input,
          outputs: iconOutputsHash(root, icon),
        };
      }),
    );
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }

  fs.mkdirSync(path.dirname(stampPath), { recursive: true });
  fs.writeFileSync(
    stampPath,
    JSON.stringify({ version: STAMP_VERSION, entries: nextEntries }, null, 2) +
      '\n',
  );
  return { rebuilt: pending.map(({ icon }) => icon.source) };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  const { values } = parseArgs({
    options: { force: { type: 'boolean' } },
  });
  const root = path.resolve(import.meta.dirname, '..');
  await buildAppIcons(root, {
    force: Boolean(values.force) || process.env.WORKBENCH_FORCE_BUILD === '1',
  });
}
