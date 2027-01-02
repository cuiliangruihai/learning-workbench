// Node's 'close' event waits for active responses, including SSE. Check shutdown
// once per local server, but wake idle clients only for the less frequent ping.
const monitors = new WeakMap();
const SHUTDOWN_CHECK_MS = 5_000;
const KEEPALIVE_MS = 30_000;

function monitor(server, viewer) {
  let pool = monitors.get(server);
  if (!pool) {
    const streams = new Set();
    let idleMs = 0;
    const timer = setInterval(() => {
      if (!server.listening) {
        for (const stream of streams) stream.end();
        return;
      }
      idleMs += SHUTDOWN_CHECK_MS;
      if (idleMs < KEEPALIVE_MS) return;
      idleMs = 0;
      for (const stream of streams) stream.writeSafe(': keepalive\n\n');
    }, SHUTDOWN_CHECK_MS);
    timer.unref?.();
    pool = { streams, timer };
    monitors.set(server, pool);
  }
  pool.streams.add(viewer);
  return () => {
    pool.streams.delete(viewer);
    if (!pool.streams.size) {
      clearInterval(pool.timer);
      monitors.delete(server);
    }
  };
}

export function closeServerStreams(server) {
  const pool = monitors.get(server);
  if (!pool) return;
  for (const stream of [...pool.streams]) stream.end();
}

export function subscribeStream(res, group, initial, onEmpty) {
  const server = res.socket?.server;
  if (!server || res.writableEnded || res.destroyed) {
    if (!res.writableEnded && !res.destroyed) res.end();
    return;
  }

  function cleanup() {
    if (!group.delete(viewer)) return;
    stop();
    if (!group.size) onEmpty?.();
  }
  function end() {
    cleanup();
    if (!res.writableEnded && !res.destroyed) res.end();
  }
  function writeSafe(chunk) {
    if (res.writableEnded || res.destroyed || res.writableNeedDrain) {
      end();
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
  }

  const viewer = { writeSafe, end };
  const stop = monitor(server, viewer);
  group.add(viewer);
  res.once?.('close', cleanup);
  res.once?.('error', cleanup);
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-store',
  });
  writeSafe(initial);
}
