import { randomUUID } from 'node:crypto';

export function createNavigation() {
  const viewers = new Set();

  function subscribe(res) {
    const server = res.socket?.server;
    if (!server || res.writableEnded || res.destroyed) {
      if (!res.writableEnded && !res.destroyed) res.end();
      return;
    }
    let timer;
    const cleanup = () => {
      if (timer) {
        clearInterval(timer);
        timer = undefined;
      }
      viewers.delete(viewer);
    };
    const writeSafe = (chunk) => {
      if (res.writableEnded || res.destroyed || res.writableNeedDrain) {
        cleanup();
        if (!res.writableEnded && !res.destroyed) res.end();
        return false;
      }
      try {
        res.write(chunk);
        return true;
      } catch {
        cleanup();
        if (!res.writableEnded && !res.destroyed) res.destroy();
        return false;
      }
    };
    const viewer = { res, cleanup, writeSafe };
    viewers.add(viewer);
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
    });
    if (!writeSafe(': connected\n\n')) return;
    timer = setInterval(() => {
      if (!server.listening) {
        cleanup();
        if (!res.writableEnded && !res.destroyed) res.end();
      } else {
        writeSafe(': keepalive\n\n');
      }
    }, 5000);
    timer.unref?.();
    res.once?.('close', cleanup);
    res.once?.('error', cleanup);
  }

  function dispatch(command) {
    const commandId = randomUUID();
    const payload =
      'data: ' + JSON.stringify({ id: commandId, ...command }) + '\n\n';
    let delivered = 0;
    for (const viewer of [...viewers]) {
      if (viewer.writeSafe(payload)) delivered++;
    }
    return { commandId, viewers: delivered };
  }

  return { subscribe, dispatch };
}
