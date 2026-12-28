import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkbench } from '../index.mjs';

export async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}

export async function startWorkbench(t, extraOptions = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'workbench-'));
  const options = {
    configFile: join(dir, 'connections.json'),
    assetDir: dir,
    vaultDir: join(dir, 'vault'),
    mockStatePath: join(dir, 'mock-state.json'),
    watchVault: false,
    ...extraOptions,
  };
  let server;
  async function restart() {
    if (server?.listening) await server[Symbol.asyncDispose]();
    server = await createWorkbench(options);
    return listen(server);
  }
  async function close() {
    if (server?.listening) await server[Symbol.asyncDispose]();
    await rm(dir, { recursive: true, force: true });
  }
  t?.after(close);
  try {
    return { ...options, base: await restart(), restart, close };
  } catch (error) {
    if (!t) await close();
    throw error;
  }
}

export async function readConfig(base) {
  const response = await fetch(base + '/api/config');
  assert.equal(response.status, 200);
  return response.json();
}

export function saveConfig(base, config, headers = {}) {
  return fetch(base + '/api/config', {
    method: 'PUT',
    headers: { origin: base, 'content-type': 'application/json', ...headers },
    body: JSON.stringify(config),
  });
}
