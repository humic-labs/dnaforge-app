import { vi } from 'vitest';
import { createTestDb } from './test-db';
import { WorkspaceSyncRuntime } from '../workspace-sync-runtime';

vi.mock('electron', () => ({
  app: { getVersion: () => '1.0.0', isPackaged: false, getPath: () => '/tmp' },
  dialog: { showErrorBox: vi.fn() },
  shell: { openExternal: vi.fn() },
  safeStorage: { isEncryptionAvailable: () => false },
}));
vi.mock('@sentry/electron/main', () => ({ captureMessage: vi.fn() }));
vi.mock('../auth/auth-config', () => ({
  getWebBaseUrl: () => 'https://web.test',
  getAuthChannel: () => 'dev',
  getRedirectScheme: () => 'dnaforge-dev',
}));

export function createWatchedRuntime(deviceId: string) {
  const db = createTestDb();
  const gates: Array<{ resolve: () => void; reject: (error: Error) => void }> = [];
  const watcher = {
    ensureWatching: vi.fn(
      () =>
        new Promise<undefined>((resolve, reject) => {
          gates.push({ resolve: () => resolve(undefined), reject });
        })
    ),
    stopWatching: vi.fn(),
    stopAll: vi.fn(),
  };
  const runtime = new WorkspaceSyncRuntime(db, {
    deviceId,
    appVersion: '1.0.0',
    watcher,
    getActiveAccountId: () => null,
  });
  return { db, runtime, watcher, gates };
}
