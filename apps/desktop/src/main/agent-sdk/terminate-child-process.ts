import type { ChildProcess } from 'node:child_process';

export const DEFAULT_CHILD_SIGKILL_GRACE_MS = 2_000;

export function terminateChildProcess(
  child: Pick<ChildProcess, 'kill' | 'once' | 'removeListener' | 'exitCode' | 'signalCode'>,
  graceMs: number = DEFAULT_CHILD_SIGKILL_GRACE_MS
): void {
  if (child.exitCode !== null || child.signalCode !== null) return;
  try {
    child.kill('SIGTERM');
  } catch {
    return;
  }
  if (graceMs <= 0) {
    try {
      child.kill('SIGKILL');
    } catch {}
    return;
  }
  let settled = false;
  const clear = () => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    child.removeListener('exit', clear);
    child.removeListener('close', clear);
  };
  const timer = setTimeout(() => {
    if (settled) return;
    clear();
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill('SIGKILL');
      } catch {}
    }
  }, graceMs);
  timer.unref?.();
  child.once('exit', clear);
  child.once('close', clear);
}
