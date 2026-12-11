import { useEffect, useCallback, useSyncExternalStore } from 'react';
import { isGitInstalled, isGitRepo, hasCommits } from '../features/workspace/git';

export type FolderGitState = 'loading' | 'no-git' | 'not-initialized' | 'no-commits' | 'tracked';

const cache = new Map<string, FolderGitState>();
const changes = new EventTarget();
const inFlight = new Map<string, Promise<void>>();

async function detectFolderGitState(folderPath: string): Promise<FolderGitState> {
  try {
    const installed = await isGitInstalled();
    if (!installed) return 'no-git';
    const isRepo = await isGitRepo(folderPath);
    if (!isRepo) return 'not-initialized';
    const hasAny = await hasCommits(folderPath);
    return hasAny ? 'tracked' : 'no-commits';
  } catch {
    return 'no-git';
  }
}

function load(folder: string): Promise<void> {
  const pending = inFlight.get(folder);
  if (pending) return pending;
  const request = detectFolderGitState(folder).then((state) => {
    inFlight.delete(folder);
    cache.set(folder, state);
    changes.dispatchEvent(new Event(folder));
  });
  inFlight.set(folder, request);
  return request;
}

export function preloadFolderGitState(folder: string) {
  if (!cache.has(folder)) void load(folder);
}

export function useFolderGitState(folderPath: string | null) {
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!folderPath) return () => {};
      changes.addEventListener(folderPath, notify);
      return () => changes.removeEventListener(folderPath, notify);
    },
    [folderPath]
  );
  const snapshot = () => (folderPath ? cache.get(folderPath) : undefined) ?? 'loading';
  const state = useSyncExternalStore(subscribe, snapshot, snapshot);
  useEffect(() => {
    if (folderPath) preloadFolderGitState(folderPath);
  }, [folderPath]);
  const refresh = useCallback(async () => {
    if (!folderPath) return;
    cache.delete(folderPath);
    await load(folderPath);
  }, [folderPath]);
  return { state, refresh };
}
