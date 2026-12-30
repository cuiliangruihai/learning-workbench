import { execFileSync, execFile } from 'node:child_process';
import { ensureWebBuild } from './start-workbench.mjs';
import { createHandler } from '../server/index.mjs';
import { listen } from '../server/testing/http.mjs';
import { mkdtemp, mkdir, rm, symlink } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const root = path.resolve(import.meta.dirname, '..');
ensureWebBuild({ root });
const dir = await mkdtemp(path.join(tmpdir(), 'markdown-test-'));
const handle = await createHandler({
  configFile: path.join(dir, 'connections.json'),
  mockStatePath: path.join(dir, 'mock-state.json'),
  vaultDir: path.join(dir, 'vault'),
  watchVault: false,
});
// Reject the first docking attempt to check that the draft stays put.
let offline = true;
const server = createServer((request, response) => {
  if (offline && request.url === '/') {
    offline = false;
    response.writeHead(503, { 'Cache-Control': 'no-store' }).end('offline');
    return;
  }
  return handle(request, response);
});
try {
  const app = path.join(dir, 'Smoke.app/Contents');
  const binary = path.join(app, 'MacOS/Smoke');
  await mkdir(path.dirname(binary), { recursive: true });
  await symlink(
    path.join(root, 'work/markdown/Markdown.app/Contents/Resources'),
    path.join(app, 'Resources'),
  );
  execFileSync(
    'swiftc',
    [
      'packages/mac-webview/LocalBundleSchemeHandler.swift',
      'apps/markdown/macos/MarkdownFile.swift',
      'apps/markdown/macos/MarkdownApp.swift',
      'apps/markdown/tests/main.swift',
      '-o',
      binary,
    ],
    { cwd: root, stdio: 'inherit' },
  );
  await listen(server);
  const { stdout } = await promisify(execFile)(
    binary,
    [String(server.address().port), path.join(dir, 'sample.md')],
    { timeout: 45000 },
  );
  console.log(stdout.trim());
} finally {
  handle.close?.();
  server.closeAllConnections();
  server.close();
  await rm(dir, { recursive: true, force: true });
}
