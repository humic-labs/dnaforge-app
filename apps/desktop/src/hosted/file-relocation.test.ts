// @vitest-environment node
import { IDBFactory as TestIDBFactory } from 'fake-indexeddb';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  mergeWorkspaceSessionFiles,
  WorkspaceSessionController,
  type WorkspaceSessionAdapter,
  type WorkspaceSessionSnapshot,
} from '@waypoint/domain-services';
import { sha256Hex } from './api';
import { createHostedFileRelocator } from './file-relocation';
import { hostedAbsolutePath } from './paths';
import { createDurableHostedRuntime } from './sync-runtime';
import { HostedSyncStore } from './sync-store';
import { createHostedVirtualFs } from './virtual-fs';

const workspaceId = '11111111-1111-4111-8111-111111111111';
const sourceId = '22222222-2222-4222-8222-222222222222';
const destinationId = '33333333-3333-4333-8333-333333333333';
const sourceBytes = new TextEncoder().encode('Original source observations');
const destinationBytes = new TextEncoder().encode('Keep the occupied destination observations');
const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const close of cleanups.splice(0)) await close();
});

async function fixture() {
  const bytesByPath = new Map([
    ['source.txt', sourceBytes.slice()],
    ['destination.txt', destinationBytes.slice()],
  ]);
  let snapshot: WorkspaceSessionSnapshot = {
    workspaceId,
    revisionId: 'accepted-before-relocation',
    revisionNumber: 1,
    files: await Promise.all(
      [...bytesByPath].map(async ([path, bytes]) => {
        const contentSha256 = await sha256Hex(bytes);
        return {
          path,
          resourceId: path === 'source.txt' ? sourceId : destinationId,
          contentSha256,
          contentRevision: `sha256:${contentSha256}`,
          sizeBytes: bytes.length,
          contentType: 'text/plain',
        };
      })
    ),
  };
  const authority: WorkspaceSessionAdapter = {
    descriptor: {
      kind: 'hosted-browser',
      authority: 'dnaforge-manifest-revisions',
      identityFidelity: 'stable-resource-id',
      capabilities: {
        createWorkspace: true,
        multiFile: true,
        write: true,
        rename: true,
        move: true,
        delete: true,
        watch: true,
        history: true,
        restore: true,
      },
    },
    listWorkspaces: async () => ({
      principal: { id: 'alice', label: 'Alice' },
      workspaces: [
        {
          workspaceId,
          displayName: 'Relocation project',
          latestRevisionId: snapshot.revisionId,
          latestRevisionNumber: snapshot.revisionNumber,
        },
      ],
    }),
    createWorkspace: vi.fn(),
    loadWorkspace: async () => structuredClone(snapshot),
    readFile: async ({ file }) => {
      const bytes = bytesByPath.get(file.path);
      if (!bytes) throw new Error(`Accepted fixture file is absent: ${file.path}`);
      return bytes.slice();
    },
    commit: vi.fn(async (input) => {
      if (input.expectedAccountId !== 'alice') throw new Error('Wrong mutation owner');
      const writes = await Promise.all(
        input.writes.map(async (write) => {
          const contentSha256 = await sha256Hex(write.bytes);
          return {
            ...write,
            contentSha256,
            contentRevision: `sha256:${contentSha256}`,
            sizeBytes: write.bytes.length,
          };
        })
      );
      const files = mergeWorkspaceSessionFiles(snapshot.files, writes, {
        removePaths: input.removePaths,
      });
      for (const removed of input.removePaths ?? []) {
        for (const path of bytesByPath.keys()) {
          if (path === removed || path.startsWith(`${removed}/`)) bytesByPath.delete(path);
        }
      }
      for (const write of input.writes) bytesByPath.set(write.path, write.bytes.slice());
      snapshot = {
        workspaceId,
        revisionId: `accepted-relocation-${snapshot.revisionNumber + 1}`,
        revisionNumber: snapshot.revisionNumber + 1,
        files,
      };
      return structuredClone(snapshot);
    }),
  };
  const store = new HostedSyncStore('relocation-collision-regression', new TestIDBFactory());
  const durable = createDurableHostedRuntime(authority, {
    store,
    lock: async (_name, operation) => operation(),
    retryDelayMs: 60_000,
  });
  const controller = new WorkspaceSessionController(durable.runtime);
  await controller.initialize(workspaceId);
  const fs = createHostedVirtualFs(controller);
  cleanups.push(async () => {
    await durable.flush(workspaceId);
    durable.dispose();
    await store.close();
  });
  return {
    fs,
    authority,
    controller,
    durable,
    store,
    accepted: () => structuredClone(snapshot),
    acceptedBytes: (path: string) => bytesByPath.get(path)?.slice(),
  };
}

describe('hosted product relocation collision boundary', () => {
  it('refuses an occupied regular-file target without changing either file or identity', async () => {
    const f = await fixture();
    const rebindCatalogFiles = vi.fn(async () => ({ updated: 1 }));
    const relocate = createHostedFileRelocator({ rename: f.fs.rename, rebindCatalogFiles });
    const root = hostedAbsolutePath(workspaceId);
    const source = hostedAbsolutePath(workspaceId, 'source.txt');
    const destination = hostedAbsolutePath(workspaceId, 'destination.txt');
    const accepted = f.accepted();
    const lease = await f.fs.beginWorkspaceMutation(root);
    const refusal = await relocate({
      workspaceRoot: root,
      oldPath: source,
      newPath: destination,
      actor: 'alice',
    }).then(
      () => null,
      (error: unknown) => error
    );
    await f.fs.endWorkspaceMutation(lease);
    await f.durable.flush(workspaceId);

    expect(refusal).toBeInstanceOf(Error);
    expect(refusal).toMatchObject({ message: expect.stringMatching(/exists|occupied/i) });
    expect(rebindCatalogFiles).not.toHaveBeenCalled();
    await expect(f.fs.readFile(source)).resolves.toEqual(sourceBytes);
    await expect(f.fs.readFile(destination)).resolves.toEqual(destinationBytes);
    expect(f.controller.getState().snapshot).toEqual(accepted);
    expect(f.accepted()).toEqual(accepted);
    expect(f.acceptedBytes('source.txt')).toEqual(sourceBytes);
    expect(f.acceptedBytes('destination.txt')).toEqual(destinationBytes);
    expect(f.accepted().files.map(({ path, resourceId }) => ({ path, resourceId }))).toEqual([
      { path: 'source.txt', resourceId: sourceId },
      { path: 'destination.txt', resourceId: destinationId },
    ]);
    expect(f.authority.commit).not.toHaveBeenCalled();
    expect((await f.store.load('alice', workspaceId))?.operations).toEqual([]);
  });

  it('relocates to a free target while retaining the unrelated occupied file', async () => {
    const f = await fixture();
    const rebindCatalogFiles = vi.fn(async () => ({ updated: 1 }));
    const relocate = createHostedFileRelocator({ rename: f.fs.rename, rebindCatalogFiles });
    const root = hostedAbsolutePath(workspaceId);
    const source = hostedAbsolutePath(workspaceId, 'source.txt');
    const destination = hostedAbsolutePath(workspaceId, 'free.txt');
    const result = await relocate({
      workspaceRoot: root,
      oldPath: source,
      newPath: destination,
      actor: 'alice',
    });
    await f.durable.flush(workspaceId);

    expect(result).toMatchObject({ newPath: destination, counts: { catalog: { updated: 1 } } });
    expect(rebindCatalogFiles).toHaveBeenCalledExactlyOnceWith({
      oldPath: source,
      newPath: destination,
      workspaceRoot: root,
      actor: 'alice',
    });
    await expect(f.fs.exists(source)).resolves.toBe(false);
    await expect(f.fs.readFile(destination)).resolves.toEqual(sourceBytes);
    await expect(
      f.fs.readFile(hostedAbsolutePath(workspaceId, 'destination.txt'))
    ).resolves.toEqual(destinationBytes);
    expect(f.accepted().files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: 'free.txt', resourceId: sourceId }),
        expect.objectContaining({ path: 'destination.txt', resourceId: destinationId }),
      ])
    );
    expect(f.accepted().files).toHaveLength(2);
    expect(f.acceptedBytes('free.txt')).toEqual(sourceBytes);
    expect(f.acceptedBytes('destination.txt')).toEqual(destinationBytes);
    expect(f.authority.commit).toHaveBeenCalledOnce();
  });

  it('keeps raw filesystem rename replacement-capable for its existing lower-level callers', async () => {
    const f = await fixture();
    const source = hostedAbsolutePath(workspaceId, 'source.txt');
    const destination = hostedAbsolutePath(workspaceId, 'destination.txt');
    await f.fs.rename(source, destination);
    await f.durable.flush(workspaceId);

    await expect(f.fs.exists(source)).resolves.toBe(false);
    await expect(f.fs.readFile(destination)).resolves.toEqual(sourceBytes);
    expect(f.accepted().files).toEqual([
      expect.objectContaining({ path: 'destination.txt', resourceId: sourceId }),
    ]);
    expect(f.acceptedBytes('source.txt')).toBeUndefined();
    expect(f.acceptedBytes('destination.txt')).toEqual(sourceBytes);
    expect(f.authority.commit).toHaveBeenCalledOnce();
  });
});
