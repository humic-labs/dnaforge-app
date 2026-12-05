import assert from 'node:assert/strict';
import { renameSync, symlinkSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
vi.mock('@sentry/electron/main', () => ({
  captureException: vi.fn(),
  captureMessage: vi.fn(),
  getCurrentScope: () => ({ setTag: vi.fn(), setContext: vi.fn() }),
}));
vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
  dialog: { showErrorBox: vi.fn() },
  app: { getPath: () => '/tmp', getVersion: () => 'test', exit: vi.fn() },
}));
import * as lease from '../workspace-sync-mutation-lease';
import { createAppendFixture, startAppend, expectAppendQueued } from './__fixtures__/existing-workspace-append';

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});
it('queued workspace root replacement cannot transfer the held old-root lease to a new symlink target', async () => {
  const f = createAppendFixture(cleanup);
  const release = await lease.acquireWorkspaceMutationShared(f.workspace);
  cleanup.push(release);
  const pending = startAppend(f);
  await expectAppendQueued(f, pending);
  const original = join(f.root, 'original-root');
  renameSync(f.workspace, original);
  const other = join(f.root, 'other-root');
  mkdirSync(other);
  writeFileSync(join(other, 'Keep.txt'), 'Other scientific workspace');
  symlinkSync(other, f.workspace, 'dir');
  release();
  await expect(pending.promise).rejects.toThrow();
  expect(f.openStore).not.toHaveBeenCalled();
  expect(f.append).not.toHaveBeenCalled();
  expect(readFileSync(join(other, 'Keep.txt'), 'utf8')).toBe('Other scientific workspace');
  expect(readFileSync(join(original, 'Keep.txt'), 'utf8')).toBe(
    'Unrelated scientific source α 007'
  );
});
