import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import {
  createMigrationIpcFixture,
  observe,
} from '../benchling-migration/__fixtures__/migration-ipc';
import * as lease from '../workspace-sync-mutation-lease';
import { workspaceMutationCapabilities as registry } from './workspace-mutation-capability';

function own(
  f: Awaited<ReturnType<typeof createMigrationIpcFixture>>,
  root: string,
  owner = f.contents.id
) {
  return lease.acquireWorkspaceMutationShared(root).then((release) => {
    const canonical = lease.workspaceMutationRootIdentity(root);
    const token = registry.issue(owner, canonical, release);
    return { token, owner, canonical, release: () => registry.release(token, owner) };
  });
}
async function refusedBeforeRelease(
  f: Awaited<ReturnType<typeof createMigrationIpcFixture>>,
  promise: Promise<unknown>
) {
  const state = observe(promise);
  await vi.waitFor(() => expect(state.kind).toBe('rejected'), { timeout: 1500, interval: 5 });
  await expect(promise).rejects.toThrow(/busy|mutation|already/i);
  expect(lease.workspaceMutationWaiterCountForTest(f.workspace)).toBe(0);
  expect(f.openStore).not.toHaveBeenCalled();
  expect(f.append).not.toHaveBeenCalled();
}
it('same native caller owning the same root is refused before waiting and can append after release', async () => {
  const f = await createMigrationIpcFixture();
  const held = await own(f, f.workspace);
  const promise = f.call();
  observe(promise);
  try {
    expect(registry.resolveOwnedWorkspaceRoot(held.token, f.contents.id)).toBe(held.canonical);
    expect(lease.tryAcquireWorkspaceMutationShared(f.workspace)).toBeNull();
    await refusedBeforeRelease(f, promise);
  } finally {
    held.release();
    await promise.catch(() => undefined);
  }
  await f.call();
  expect(f.append).toHaveBeenCalledOnce();
});
it('reentry tokens do not hide the same caller session owning the target root', async () => {
  const f = await createMigrationIpcFixture();
  const held = await own(f, f.workspace);
  const second = registry.issueReentry(held.token, f.contents.id, held.canonical);
  assert(second);
  held.release();
  const promise = f.call();
  observe(promise);
  try {
    expect(registry.resolveOwnedWorkspaceRoot(second, f.contents.id)).toBe(held.canonical);
    await refusedBeforeRelease(f, promise);
  } finally {
    registry.release(second, f.contents.id);
    await promise.catch(() => undefined);
  }
});
it('closing tokenless session still holding an active physical operation rejects self-owned append', async () => {
  const f = await createMigrationIpcFixture();
  const held = await own(f, f.workspace);
  let finish: (() => void) | undefined;
  const operation = registry.runWithToken(
    held.token,
    f.contents.id,
    held.canonical,
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      })
  );
  assert(finish);
  held.release();
  expect(registry.resolveOwnedWorkspaceRoot(held.token, f.contents.id)).toBeNull();
  expect(registry.activeCountForTest(f.contents.id)).toBe(1);
  expect(lease.tryAcquireWorkspaceMutationShared(f.workspace)).toBeNull();
  const promise = f.call();
  observe(promise);
  try {
    await refusedBeforeRelease(f, promise);
  } finally {
    finish();
    await operation;
    await promise.catch(() => undefined);
  }
  expect(registry.activeCountForTest(f.contents.id)).toBe(0);
});
it('same caller canonical alias ownership is refused without accepting a different path spelling', async () => {
  const f = await createMigrationIpcFixture();
  const alias = join(f.root, 'workspace-alias');
  symlinkSync(f.workspace, alias, 'dir');
  const held = await own(f, alias);
  const promise = f.call();
  observe(promise);
  try {
    expect(held.canonical).toBe(lease.workspaceMutationRootIdentity(f.workspace));
    await refusedBeforeRelease(f, promise);
  } finally {
    held.release();
    await promise.catch(() => undefined);
  }
});
it('same caller ownership of another root does not reject this idle target', async () => {
  const f = await createMigrationIpcFixture();
  const other = join(f.root, 'other');
  mkdirSync(other);
  const held = await own(f, other);
  try {
    await expect(f.call()).resolves.toHaveProperty('run');
    expect(f.append).toHaveBeenCalledOnce();
    expect(registry.resolveOwnedWorkspaceRoot(held.token, f.contents.id)).toBe(held.canonical);
    expect(lease.tryAcquireWorkspaceMutationShared(other)).toBeNull();
  } finally {
    held.release();
  }
});
it.each(['foreign', 'native-background'] as const)(
  'accepted append still waits behind %s ownership instead of refusing it as self-owned',
  async (kind) => {
    const f = await createMigrationIpcFixture();
    const release = await lease.acquireWorkspaceMutationShared(f.workspace);
    const token =
      kind === 'foreign'
        ? registry.issue(
            f.contents.id + 1,
            lease.workspaceMutationRootIdentity(f.workspace),
            release
          )
        : null;
    const promise = f.call();
    const state = observe(promise);
    try {
      await vi.waitFor(() =>
        expect(lease.workspaceMutationWaiterCountForTest(f.workspace)).toBe(1)
      );
      expect(state.kind).toBe('pending');
      expect(f.openStore).not.toHaveBeenCalled();
      expect(f.append).not.toHaveBeenCalled();
      if (token) registry.release(token, f.contents.id + 1);
      else release();
      await expect(promise).resolves.toHaveProperty('run');
      expect(f.append).toHaveBeenCalledOnce();
    } finally {
      if (token) registry.release(token, f.contents.id + 1);
      else release();
      await promise.catch(() => undefined);
    }
  }
);
it('self-ownership acquired while native source preparation awaits is rechecked before queueing', async () => {
  const f = await createMigrationIpcFixture();
  let finish:
    | ((value: { archivePath: string; sourceDisplayName: string; managed: boolean }) => void)
    | undefined;
  f.prepare.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  const promise = f.call();
  observe(promise);
  await vi.waitFor(() => expect(f.prepare).toHaveBeenCalledOnce());
  const held = await own(f, f.workspace);
  assert(finish);
  finish({ archivePath: f.zip, sourceDisplayName: 'source.zip', managed: false });
  try {
    await refusedBeforeRelease(f, promise);
  } finally {
    held.release();
    await promise.catch(() => undefined);
  }
});
