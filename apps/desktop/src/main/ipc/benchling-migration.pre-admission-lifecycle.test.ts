import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import {
  createMigrationIpcFixture,
  observe,
} from '../benchling-migration/__fixtures__/migration-ipc';
import * as lease from '../workspace-sync-mutation-lease';

function navigate(f: Awaited<ReturnType<typeof createMigrationIpcFixture>>, kind: string) {
  if (kind === 'destroy') f.destroy();
  else if (kind === 'gone') f.contents.emit('render-process-gone', {}, { reason: 'crashed' });
  else
    f.contents.emit(
      'did-start-navigation',
      { isMainFrame: true, isSameDocument: false },
      f.frame.url,
      false,
      true
    );
}
it.each(['foreign', 'copied-frame', 'subframe', 'untrusted-url', 'destroyed'] as const)(
  'actual IPC refuses %s before any source preparation or coordinator admission',
  async (kind) => {
    const f = await createMigrationIpcFixture();
    let event: unknown = f.event;
    if (kind === 'foreign') {
      const foreign = Object.assign(new EventEmitter(), {
        id: 43,
        isDestroyed: () => false,
        mainFrame: { url: f.frame.url },
      });
      f.transport.owners.set(foreign, { webContents: foreign });
      event = { sender: foreign, senderFrame: foreign.mainFrame };
    }
    if (kind === 'copied-frame' || kind === 'subframe')
      event = { sender: f.contents, senderFrame: { url: f.frame.url } };
    if (kind === 'untrusted-url') f.frame.url = 'https://untrusted.invalid/';
    if (kind === 'destroyed') f.destroy();
    await expect(f.call(event)).rejects.toThrow();
    expect(f.prepare).not.toHaveBeenCalled();
    expect(f.transport.path).not.toHaveBeenCalled();
    expect(f.invoke).not.toHaveBeenCalled();
    expect(f.openStore).not.toHaveBeenCalled();
  }
);
it.each(['navigation', 'gone', 'destroy'] as const)(
  'document %s during source preparation aborts before coordinator/source intake',
  async (kind) => {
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
    const state = observe(promise);
    await vi.waitFor(() => expect(f.prepare).toHaveBeenCalledOnce());
    navigate(f, kind);
    assert(finish);
    finish({ archivePath: f.zip, sourceDisplayName: 'source.zip', managed: false });
    await expect(promise).rejects.toThrow();
    expect(state.kind).toBe('rejected');
    expect(f.invoke).not.toHaveBeenCalled();
    expect(f.openStore).not.toHaveBeenCalled();
  }
);
it.each(['navigation', 'gone', 'destroy'] as const)(
  'native %s cancels actual queued coordinator acceptance and removes the waiter',
  async (kind) => {
    const f = await createMigrationIpcFixture();
    const release = await lease.acquireWorkspaceMutationShared(f.workspace);
    const promise = f.call();
    const state = observe(promise);
    try {
      await vi.waitFor(() =>
        expect(lease.workspaceMutationWaiterCountForTest(f.workspace)).toBe(1)
      );
      expect(f.openStore).not.toHaveBeenCalled();
      navigate(f, kind);
      await vi.waitFor(() => expect(state.kind).toBe('rejected'), { timeout: 1500, interval: 5 });
      expect(lease.workspaceMutationWaiterCountForTest(f.workspace)).toBe(0);
      expect(f.openStore).not.toHaveBeenCalled();
      expect(f.append).not.toHaveBeenCalled();
    } finally {
      release();
      await promise.catch(() => undefined);
    }
  }
);
it('expected native main-window replacement while queued is revalidated before adoption', async () => {
  const f = await createMigrationIpcFixture();
  const release = await lease.acquireWorkspaceMutationShared(f.workspace);
  const promise = f.call();
  observe(promise);
  try {
    await vi.waitFor(() => expect(lease.workspaceMutationWaiterCountForTest(f.workspace)).toBe(1));
    f.setExpected({ webContents: { id: 999 } });
    release();
    await expect(promise).rejects.toThrow();
    expect(f.openStore).not.toHaveBeenCalled();
    expect(f.append).not.toHaveBeenCalled();
  } finally {
    release();
    await promise.catch(() => undefined);
  }
});
it('pre-admission signal is native-owned and unchanged subframe/same-document activity does not cancel import', async () => {
  const f = await createMigrationIpcFixture();
  const release = await lease.acquireWorkspaceMutationShared(f.workspace);
  const promise = f.call();
  observe(promise);
  try {
    await vi.waitFor(() => expect(lease.workspaceMutationWaiterCountForTest(f.workspace)).toBe(1));
    const observedCall: readonly unknown[] = f.invoke.mock.calls[0] ?? [];
    const options = Reflect.get(observedCall, 3);
    assert(options && typeof options === 'object');
    const signal = Reflect.get(options, 'signal');
    assert(signal instanceof AbortSignal);
    expect(signal.aborted).toBe(false);
    f.contents.emit(
      'did-start-navigation',
      { isMainFrame: false, isSameDocument: false },
      f.frame.url,
      false,
      false
    );
    f.contents.emit(
      'did-start-navigation',
      { isMainFrame: true, isSameDocument: true },
      f.frame.url,
      true,
      true
    );
    expect(signal.aborted).toBe(false);
    release();
    await promise;
    expect(f.append).toHaveBeenCalledOnce();
  } finally {
    release();
    await promise.catch(() => undefined);
  }
});
it('after adoption native document shutdown does not revoke the persisted background import', async () => {
  const f = await createMigrationIpcFixture();
  let finish: ((value: unknown) => void) | undefined;
  f.append.mockImplementation(
    (run) =>
      new Promise((resolve) => {
        finish = () => resolve(run);
      })
  );
  const promise = f.call();
  observe(promise);
  try {
    await vi.waitFor(() => expect(f.append).toHaveBeenCalledOnce());
    expect(f.store.getRun()).not.toBeNull();
    navigate(f, 'navigation');
    assert(finish);
    finish(undefined);
    await expect(promise).resolves.toHaveProperty('run');
    expect(f.store.getRun()).not.toBeNull();
  } finally {
    finish?.(undefined);
    await promise.catch(() => undefined);
  }
});
it('repeat completed requests install one native lifecycle set rather than per-request listener leaks', async () => {
  const f = await createMigrationIpcFixture();
  await f.call();
  const events = [
    'did-start-navigation',
    'did-frame-navigate',
    'did-stop-loading',
    'render-process-gone',
    'destroyed',
  ];
  const counts = events.map((name) => f.contents.listenerCount(name));
  for (let i = 0; i < 4; i++) await f.call();
  expect(events.map((name) => f.contents.listenerCount(name))).toEqual(counts);
  expect(f.append).toHaveBeenCalledTimes(5);
});
it.each([false, true])(
  'native picker acceptance preserves native admission options with reviewed choices %s',
  async (reviewed) => {
    const f = await createMigrationIpcFixture();
    f.transport.dialog.mockResolvedValue({ canceled: false, filePaths: [f.zip] });
    const request = { workspaceDbId: 7, ...(reviewed ? { reviewedTables: [] } : {}) };
    const result = await f.call(undefined, request);
    expect(result).toHaveProperty('run');
    expect(f.transport.dialog).toHaveBeenCalledOnce();
    expect(f.prepare).toHaveBeenCalledOnce();
    const call = f.invoke.mock.calls[0];
    assert(call);
    const options = Reflect.get(call, 3);
    assert(options && typeof options === 'object');
    expect(Reflect.get(options, 'signal')).toBeInstanceOf(AbortSignal);
    expect(Reflect.get(options, 'assertCurrent')).toBeTypeOf('function');
    expect(call[2]).toEqual(reviewed ? [] : undefined);
    expect(f.append).toHaveBeenCalledOnce();
  }
);
it('native picker navigation revocation prevents source preparation after user selection resolves', async () => {
  const f = await createMigrationIpcFixture();
  let finish: ((value: { canceled: boolean; filePaths: string[] }) => void) | undefined;
  f.transport.dialog.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  const promise = f.call(undefined, { workspaceDbId: 7 });
  observe(promise);
  await vi.waitFor(() => expect(f.transport.dialog).toHaveBeenCalledOnce());
  navigate(f, 'navigation');
  assert(finish);
  finish({ canceled: false, filePaths: [f.zip] });
  await expect(promise).rejects.toThrow();
  expect(f.prepare).not.toHaveBeenCalled();
  expect(f.invoke).not.toHaveBeenCalled();
});
it('navigation during dropped-path authorization refuses before source preparation', async () => {
  const f = await createMigrationIpcFixture();
  let finish: ((path: string) => void) | undefined;
  f.transport.path.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  const promise = f.call();
  observe(promise);
  await vi.waitFor(() => expect(f.transport.path).toHaveBeenCalledOnce());
  navigate(f, 'navigation');
  assert(finish);
  finish(f.zip);
  await expect(promise).rejects.toThrow();
  expect(f.prepare).not.toHaveBeenCalled();
  expect(f.invoke).not.toHaveBeenCalled();
});
