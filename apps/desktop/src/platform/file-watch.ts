import { platform } from './index';

export function watchFile(path: string, changed?: () => void) {
  const bridge = platform();
  let stopped = false;
  const ready = bridge.fs.watchFile(path);
  const unsubscribe =
    changed &&
    bridge.on('file-changed', (file) => {
      if (!stopped && file === path) changed();
    });
  return {
    ready,
    stop() {
      if (stopped) return;
      stopped = true;
      unsubscribe?.();
      void ready.then(() => bridge.fs.unwatchFile(path)).catch(() => {});
    },
  };
}
