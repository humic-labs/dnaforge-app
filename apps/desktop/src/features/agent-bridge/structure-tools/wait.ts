import { useCanvasStore } from '../../canvas/public/store';
import { useStructure3dStore } from '../../page/public/embeds/structure3d/store';
import { throwIfAborted } from './source-preflight';

function createAbortError(): Error {
  const error = new Error('Operation canceled.');
  error.name = 'AbortError';
  return error;
}

export function waitForNextStructureSignal(
  delayMs: number,
  signal?: AbortSignal
): Promise<void> {
  throwIfAborted(signal);
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let unsubscribeCanvas: (() => void) | undefined;
    let unsubscribeStructure: (() => void) | undefined;

    const cleanup = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      unsubscribeCanvas?.();
      unsubscribeCanvas = undefined;
      unsubscribeStructure?.();
      unsubscribeStructure = undefined;
      signal?.removeEventListener('abort', onAbort);
    };

    const wake = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(createAbortError());
    };

    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) {
      onAbort();
      return;
    }

    unsubscribeCanvas = useCanvasStore.subscribe(wake);
    unsubscribeStructure = useStructure3dStore.subscribe(wake);
    timer = setTimeout(wake, Math.max(0, delayMs));
  });
}

export async function waitForStructureCondition<T>(options: {
  timeoutMs: number;
  pollIntervalMs: number;
  signal?: AbortSignal;
  initialWait?: boolean;
  check: () => Promise<T | undefined> | T | undefined;
}): Promise<T | undefined> {
  throwIfAborted(options.signal);
  const deadline = Date.now() + options.timeoutMs;
  if (options.initialWait) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return undefined;
    await waitForNextStructureSignal(Math.min(options.pollIntervalMs, remaining), options.signal);
  }
  for (;;) {
    throwIfAborted(options.signal);
    const result = await options.check();
    throwIfAborted(options.signal);
    if (result !== undefined) return result;
    const remaining = deadline - Date.now();
    if (remaining <= 0) return undefined;
    await waitForNextStructureSignal(Math.min(options.pollIntervalMs, remaining), options.signal);
  }
}
