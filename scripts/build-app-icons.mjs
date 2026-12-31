// Regenerate the checked-in icons on macOS with librsvg (brew install librsvg).
// Normal app builds only copy the results and need no SVG renderer.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-icons-'));
const set = path.join(temp, 'AppIcon.iconset');

function render(source) {
  const base = path.join(root, source);
  const master = path.join(temp, 'master.png');
  execFileSync('rsvg-convert', ['-w', '1024', '-o', master, base + '.svg']);
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const suffix = scale === 2 ? '@2x' : '';
      const png = path.join(set, `icon_${size}x${size}${suffix}.png`);
      const pixels = String(size * scale);
      execFileSync('sips', ['-z', pixels, pixels, master, '--out', png]);
    }
  }
  execFileSync('iconutil', ['-c', 'icns', set, '-o', base + '.icns']);
}

try {
  fs.mkdirSync(set);
  render('src-tauri/icons/icon');
  fs.copyFileSync(
    path.join(set, 'icon_128x128.png'),
    path.join(root, 'src-tauri/icons/icon.png'),
  );
  render('apps/quick-ink/macos/AppIcon');
  render('apps/markdown/macos/AppIcon');
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
