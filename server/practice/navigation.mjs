import { randomUUID } from 'node:crypto';
import { subscribeStream } from './event-stream.mjs';

export function createNavigation() {
  const viewers = new Set();

  function subscribe(res) {
    subscribeStream(res, viewers, ': connected\n\n');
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
