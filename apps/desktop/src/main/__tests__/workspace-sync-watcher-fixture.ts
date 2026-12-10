import { vi } from 'vitest';
import {
  ManagedWorkspaceSyncWatcher,
  type WatchDirectoryCallback,
} from '../workspace-sync-watcher';
import { createTestDb } from './test-db';

export function workspaceWatcherFixtures(workspaceIds: readonly string[]) {
  const cleanups: Array<() => void> = [];
  function fixture(debounceMs = 0) {
    const db = createTestDb();
    db.exec(
      'CREATE TABLE workspaces(id INTEGER, path TEXT, repo_uuid TEXT, archived_at INTEGER, trashed_at INTEGER)'
    );
    const insert = db.prepare('INSERT INTO workspaces VALUES (?, ?, ?, NULL, NULL)');
    workspaceIds.forEach((id, index) => insert.run(index + 1, '/synthetic/' + id, id));
    const callbacks: WatchDirectoryCallback[] = [];
    const closes: Array<ReturnType<typeof vi.fn>> = [];
    const intervals: Array<() => void> = [];
    const gates: Array<{
      resolve: (value: string | null) => void;
      reject: (error: Error) => void;
    }> = [];
    const clearPollInterval = vi.fn();
    const onWorkspaceChanged = vi.fn();
    const computeFingerprint = vi.fn(
      () => new Promise<string | null>((resolve, reject) => gates.push({ resolve, reject }))
    );
    const watchDirectory = vi.fn((_path: string, callback: WatchDirectoryCallback) => {
      callbacks.push(callback);
      const close = vi.fn();
      closes.push(close);
      return { close };
    });
    const setPollInterval = vi.fn((callback: () => void) => {
      intervals.push(callback);
      return callback;
    });
    const watcher = new ManagedWorkspaceSyncWatcher(db, {
      watchDirectory,
      computeFingerprint,
      setPollInterval,
      clearPollInterval,
      onWorkspaceChanged,
      debounceMs,
    });
    cleanups.push(() => {
      watcher.stopAll();
      gates.forEach((gate) => gate.resolve(null));
      db.close();
    });
    return {
      watcher,
      callbacks,
      closes,
      intervals,
      gates,
      clearPollInterval,
      onWorkspaceChanged,
      computeFingerprint,
      watchDirectory,
      setPollInterval,
    };
  }
  return {
    fixture,
    dispose() {
      for (const cleanup of cleanups.splice(0)) cleanup();
    },
  };
}
