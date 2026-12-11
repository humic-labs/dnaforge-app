import { useEffect, useState } from 'react';
import { watchFile } from '../../platform/file-watch';
import { platform } from '../../platform';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import type { DocumentAvailability } from '../../shared/document-availability';
import { checkDocumentOpen } from './check-document-open';

const unchecked = { state: 'unchecked' } as const;
const checking = { state: 'checking' } as const;
const maxConcurrentChecks = 3;
const queuedChecks: (() => void)[] = [];
let runningChecks = 0;

async function limitBackgroundChecks(operation: () => Promise<void>) {
  if (runningChecks === maxConcurrentChecks)
    await new Promise<void>((resolve) => queuedChecks.push(resolve));
  else runningChecks++;
  try {
    await operation();
  } finally {
    const next = queuedChecks.shift();
    if (next) next();
    else runningChecks--;
  }
}

export function useDocumentAvailability(
  workspaceRoot: string | undefined,
  path: string | undefined,
  isPackage = false
): DocumentAvailability | typeof checking | undefined {
  const canCheck = Boolean(workspaceRoot && path && platform().workspace?.checkDocument);
  const [result, setResult] = useState<{
    workspaceRoot: string | undefined;
    path: string;
    isPackage: boolean;
    availability: DocumentAvailability;
  }>();

  useEffect(() => {
    if (!canCheck || !path) return;
    const { on } = platform();
    let disposed = false;
    let attempt = 0;
    let running = false;
    let runtimeBlocked = false;
    let runtimeReady = false;
    let readyRevision = 0;
    const watches = new Map<string, ReturnType<typeof watchFile>>();
    const update = (availability: DocumentAvailability) =>
      setResult({ workspaceRoot, path, isPackage, availability });
    const watch = (target: string) => {
      if (watches.has(target)) return;
      const watcher = watchFile(target);
      void watcher.ready.catch(() => {});
      watches.set(target, watcher);
    };
    const check = () => {
      attempt++;
      runtimeBlocked = false;
      if (running) return;
      running = true;
      void limitBackgroundChecks(async () => {
        try {
          while (!disposed) {
            const current = attempt;
            const checkedRevision = readyRevision;
            const availability = await checkDocumentOpen({
              workspaceRoot,
              path,
              package: isPackage,
              previewLargeFastq: true,
            });
            if (disposed) return;
            if (current !== attempt) continue;
            runtimeBlocked = availability.state === 'blocked' && availability.code === 'runtime';
            if (runtimeBlocked && checkedRevision !== readyRevision) continue;
            const needed = new Set([
              path,
              ...('paths' in availability ? (availability.paths ?? []) : []),
            ]);
            for (const target of needed) watch(target);
            for (const [target, watcher] of watches) {
              if (needed.has(target)) continue;
              watcher.stop();
              watches.delete(target);
            }
            update(availability);
            return;
          }
        } finally {
          running = false;
        }
      });
    };
    const stopListening = on('file-changed', (changed) => {
      if (watches.has(changed)) check();
    });
    const stopRuntime = on('sidecar:status', (status) => {
      const ready = status === 'ready';
      if (ready === runtimeReady) return;
      runtimeReady = ready;
      if (ready) {
        readyRevision++;
        if (runtimeBlocked) check();
      }
    });
    const stopRefresh = useWorkspaceStore.subscribe((state, previous) => {
      if (state.fileTreeRefreshToken !== previous.fileTreeRefreshToken) check();
    });
    watch(path);
    check();
    return () => {
      disposed = true;
      stopRefresh();
      stopListening();
      stopRuntime();
      for (const watcher of watches.values()) watcher.stop();
    };
  }, [canCheck, workspaceRoot, path, isPackage]);

  if (!path) return;
  if (!canCheck) return unchecked;
  if (
    result?.path === path &&
    result.workspaceRoot === workspaceRoot &&
    result.isPackage === isPackage
  )
    return result.availability;
  return checking;
}
