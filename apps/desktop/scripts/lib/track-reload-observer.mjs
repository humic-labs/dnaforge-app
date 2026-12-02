import { closeSync, constants, fstatSync, openSync, readSync, realpathSync, watch } from 'node:fs';
import { join } from 'node:path';

const transition =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z) renderer_(load_started|did_finish_load|shell_ready|shell_invalidated) load=([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})\n/gm;

export function watchTrackReload(profile, { previousLoadId, startedAtMs, deadline }) {
  const file = join(profile, 'logs', 'main-boot.log');
  const { promise: ready, resolve } = Promise.withResolvers();
  let fd;
  let watcher;
  let offset;
  let expectedLoadId;
  function close() {
    watcher?.close();
    if (fd !== undefined) closeSync(fd);
    fd = undefined;
  }
  function check() {
    if (fd === undefined || !expectedLoadId || Date.now() >= deadline) return;
    try {
      const length = fstatSync(fd).size - offset;
      if (length <= 0) return;
      const buffer = Buffer.alloc(length);
      const count = readSync(fd, buffer, 0, length, offset);
      let loadId;
      let pageLoaded = false;
      let readyAt;
      for (const [, at, event, id] of buffer.toString('utf8', 0, count).matchAll(transition)) {
        if (event === 'load_started' || event === 'shell_invalidated') {
          loadId = event === 'load_started' && Date.parse(at) >= startedAtMs ? id : undefined;
          pageLoaded = false;
          readyAt = undefined;
        } else if (id === loadId && event === 'did_finish_load') {
          pageLoaded = true;
        } else if (id === loadId && pageLoaded && event === 'shell_ready') {
          readyAt = Date.parse(at);
        }
      }
      const now = Date.now();
      if (loadId === expectedLoadId && readyAt >= startedAtMs && readyAt <= now && now < deadline) {
        resolve({
          startup: { loadId, pageLoaded: true, shellReady: true },
          mainObservation: {
            eventElapsedMs: readyAt - startedAtMs,
            observedElapsedMs: now - startedAtMs,
          },
        });
      }
    } catch {
      close();
    }
  }
  try {
    if (realpathSync(file) !== file) return;
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1) {
      close();
      return;
    }
    offset = stat.size;
    watcher = watch(file, (event) => (event === 'rename' ? close() : check()));
    watcher.on('error', close);
    return {
      ready,
      close,
      expectLoad(loadId) {
        if (loadId === expectedLoadId) return;
        expectedLoadId = loadId !== previousLoadId ? loadId : undefined;
        check();
      },
    };
  } catch {
    close();
  }
}
