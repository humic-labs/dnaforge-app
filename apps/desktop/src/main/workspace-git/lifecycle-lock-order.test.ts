import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serializeGenBank } from '@waypoint/sequence-utils';
import type { NativeFileDocumentOwner } from '../file-document-owner';

type Deferred<T = void> = {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
};

function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const harness = vi.hoisted(() => ({
  db: null as Database.Database | null,
  userDataDir: '/tmp',
  documents: null as NativeFileDocumentOwner | null,
  handlers: new Map<string, (...args: any[]) => Promise<any>>(),
  onFlush: null as (() => Promise<void>) | null,
  wrapCleanPaths: null as
    | ((
        paths: readonly string[],
        operation: () => Promise<unknown>,
        delegate: (paths: readonly string[], operation: () => Promise<unknown>) => Promise<unknown>
      ) => Promise<unknown>)
    | null,
}));

vi.mock('electron', () => ({
  app: { getPath: () => harness.userDataDir, getVersion: () => '1.0.0', isPackaged: false },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  dialog: { showErrorBox: vi.fn() },
  shell: { trashItem: async (path: string) => rmSync(path, { recursive: true, force: true }) },
  safeStorage: { isEncryptionAvailable: () => false },
}));

vi.mock('../../shared/ipc-contract', () => ({
  handleGroup: (_contract: unknown, handlers: Record<string, (...args: any[]) => Promise<any>>) => {
    for (const [name, handler] of Object.entries(handlers)) harness.handlers.set(name, handler);
  },
  mainIpc: { handle: vi.fn(), on: vi.fn() },
  sendRendererIpc: vi.fn(),
}));

vi.mock('../ipc/database', () => ({ getDb: () => harness.db }));
vi.mock('../ipc/path-allowlist', () => ({
  assertSafePath: async (path: string) => path,
  assertSafeWritablePath: async (path: string) => path,
  withSafeWritablePath: async (path: string, operation: (path: string) => unknown) =>
    operation(path),
  withSafeWritablePaths: async (
    paths: { path: string }[],
    operation: (paths: string[]) => unknown
  ) => operation(paths.map(({ path }) => path)),
}));

vi.mock('../features/native-documents', () => ({
  nativeDocuments: {
    flushDirtyDocumentClients: async () => {
      if (harness.onFlush) await harness.onFlush();
    },
    fileDocuments: {
      withCleanPaths: (paths: readonly string[], operation: () => Promise<unknown>) => {
        const delegate = (nextPaths: readonly string[], nextOp: () => Promise<unknown>) =>
          harness.documents!.withCleanPaths(nextPaths, nextOp);
        return harness.wrapCleanPaths
          ? harness.wrapCleanPaths(paths, operation, delegate)
          : delegate(paths, operation);
      },
      assertClean: (path: string) => harness.documents!.assertClean(path),
      rootRelinkBlocker: async () => null,
    },
  },
}));

vi.mock('../scientific-migration-recovery', () => ({
  ensureScientificEnrollmentCheckpoint: async () => undefined,
}));
vi.mock('../analytics', () => ({ trackEvent: vi.fn() }));
vi.mock('../auth/session-store', () => ({ getActiveStoredSession: async () => null }));

import { createFileTestDb } from '../__tests__/test-db';
import { ensureSchema } from '../schema';
import { createNativeFileDocuments } from '../native-file-documents';
import { rememberOriginalDefaultProject } from '../original-default-project';
import {
  acquireWorkspaceMutationShared,
  acquireWorkspaceSyncMutationLease,
} from '../workspace-sync-mutation-lease';
import { initManagedRepo, commitAllIfDirty } from './index';
import { registerWorkspaceGitHandlers } from '../ipc/workspace-git';

const cleanup: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  harness.onFlush = null;
  harness.wrapCleanPaths = null;
  harness.handlers.clear();
  for (const run of cleanup.splice(0).reverse()) await run();
  harness.documents = null;
  harness.db = null;
  harness.userDataDir = '/tmp';
});

function genbank(name: string): string {
  return serializeGenBank({
    id: name,
    name,
    sequence: 'ACGTACGTACGT',
    length: 12,
    circular: false,
    annotations: [],
  });
}

async function flushMicrotasks(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

async function setupWorkspaceFixture(label: string) {
  const f = createFileTestDb(label);
  cleanup.push(f.cleanup);
  harness.db = f.db;
  const baseDir = realpathSync(f.tmpDir);
  harness.userDataDir = join(baseDir, 'userData');
  const managedRoot = join(harness.userDataDir, 'managed-workspaces');
  const originalRoot = join(managedRoot, 'original-uuid', 'repo');
  const repoPath = join(managedRoot, 'project-uuid', 'repo');
  mkdirSync(originalRoot, { recursive: true });
  mkdirSync(repoPath, { recursive: true });
  ensureSchema(f.db, f.dbPath);

  const originalRow = f.db
    .prepare('INSERT INTO workspaces (name, path, repo_uuid, created_at) VALUES (?, ?, ?, ?)')
    .run('My Project', originalRoot, 'original-uuid', 1);
  rememberOriginalDefaultProject(f.db, Number(originalRow.lastInsertRowid));

  f.db
    .prepare('INSERT INTO workspaces (name, path, repo_uuid, created_at) VALUES (?, ?, ?, ?)')
    .run('Test Project', repoPath, 'project-uuid', 2);

  await initManagedRepo(repoPath);
  writeFileSync(join(repoPath, 'notes.txt'), 'original notes\n');
  await commitAllIfDirty(repoPath, 'baseline');

  const documents = createNativeFileDocuments({
    db: () => f.db,
    workspaceRoots: () => [originalRoot, repoPath],
    writableWorkspaceRoots: () => [originalRoot, repoPath],
    profileDirectory: () => harness.userDataDir,
  });
  harness.documents = documents;
  cleanup.push(() => documents.close());

  registerWorkspaceGitHandlers();
  const indexManagedCatalogHead = harness.handlers.get('indexManagedCatalogHead');
  const transitionLifecycle = harness.handlers.get('transitionLifecycle');
  const purgeTrashed = harness.handlers.get('purgeTrashed');
  if (!indexManagedCatalogHead || !transitionLifecycle || !purgeTrashed) {
    throw new Error('Expected workspace IPC handlers to be registered.');
  }
  const event = { sender: { id: 101 } };

  return {
    db: f.db,
    repoPath,
    documents,
    indexManagedCatalogHead: (preserveRelPaths: string[] = []) =>
      indexManagedCatalogHead(event, { repoPath, preserveRelPaths }),
    transitionLifecycle: (request: { action: string; repoPath?: string; repoUuid?: string }) =>
      transitionLifecycle(event, request),
    purgeTrashed: (repoUuid: string) => purgeTrashed(event, { repoUuid }),
  };
}

describe('workspace lifecycle and clean-path lock ordering', () => {
  it('completes concurrent indexManagedCatalogHead and archive when archive arrives before clean-path migration', async () => {
    const f = await setupWorkspaceFixture('lock-order-before-clean');
    writeFileSync(join(f.repoPath, 'Incoming.gb'), genbank('Incoming'));

    const flushEntered = deferred();
    const allowFlush = deferred();
    harness.onFlush = async () => {
      flushEntered.resolve();
      await allowFlush.promise;
    };

    const indexing = f.indexManagedCatalogHead();
    await flushEntered.promise;

    const archiving = f.transitionLifecycle({ action: 'archive-by-path', repoPath: f.repoPath });
    await flushMicrotasks();

    allowFlush.resolve();
    const [indexResult, archiveResult] = await Promise.all([indexing, archiving]);

    expect(indexResult.migrationIssues).toEqual([]);
    expect(indexResult.healedFileCount).toBe(1);
    expect(existsSync(join(f.repoPath, 'Incoming', 'Incoming.gb'))).toBe(true);
    expect(archiveResult).toEqual({ changed: 1 });
    expect(
      f.db.prepare('SELECT archived_at FROM workspaces WHERE path = ?').get(f.repoPath)
    ).toMatchObject({ archived_at: expect.any(Number) });
  });

  it('completes concurrent indexManagedCatalogHead and archive when archive arrives while indexing holds clean paths', async () => {
    const f = await setupWorkspaceFixture('lock-order-inside-clean');
    writeFileSync(join(f.repoPath, 'Incoming.gb'), genbank('Incoming'));

    const insideCleanPaths = deferred();
    const allowCleanPathsExit = deferred();
    let intercepted = false;
    harness.wrapCleanPaths = (paths, operation, delegate) => {
      if (!intercepted && !paths.includes(f.repoPath)) {
        intercepted = true;
        return delegate(paths, async () => {
          insideCleanPaths.resolve();
          await allowCleanPathsExit.promise;
          return operation();
        });
      }
      return delegate(paths, operation);
    };

    const indexing = f.indexManagedCatalogHead();
    await insideCleanPaths.promise;

    const archiving = f.transitionLifecycle({ action: 'archive-by-path', repoPath: f.repoPath });
    const archiveOutcome = archiving.then(
      (value) => ({ status: 'fulfilled' as const, value }),
      (reason) => ({ status: 'rejected' as const, reason })
    );
    await flushMicrotasks();

    allowCleanPathsExit.resolve();
    const [indexResult, archiveSettled] = await Promise.all([indexing, archiveOutcome]);

    expect(indexResult.migrationIssues).toEqual([]);
    expect(indexResult.healedFileCount).toBe(1);
    expect(archiveSettled).toEqual({ status: 'fulfilled', value: { changed: 1 } });
    expect(
      f.db.prepare('SELECT archived_at FROM workspaces WHERE path = ?').get(f.repoPath)
    ).toMatchObject({ archived_at: expect.any(Number) });
  });

  it('serializes purgeTrashed behind an active mutation that acquires clean paths', async () => {
    const f = await setupWorkspaceFixture('lock-order-purge');
    f.db
      .prepare('UPDATE workspaces SET trashed_at = ? WHERE repo_uuid = ?')
      .run(100, 'project-uuid');

    const releaseMutation = await acquireWorkspaceMutationShared(f.repoPath);
    let cleanPathProtected = false;
    const purging = f.purgeTrashed('project-uuid').then(
      (value) => ({ status: 'fulfilled' as const, value }),
      (reason) => ({ status: 'rejected' as const, reason })
    );
    await flushMicrotasks();

    let cleanError: unknown = null;
    try {
      await f.documents.withCleanPaths([join(f.repoPath, 'notes.txt')], async () => {
        cleanPathProtected = true;
      });
    } catch (error) {
      cleanError = error;
    } finally {
      releaseMutation();
    }

    const purgeSettled = await purging;
    expect(cleanError).toBeNull();
    expect(cleanPathProtected).toBe(true);
    expect(purgeSettled).toEqual({ status: 'fulfilled', value: { purged: true } });
    expect(existsSync(f.repoPath)).toBe(false);
    expect(
      f.db.prepare('SELECT COUNT(*) AS n FROM workspaces WHERE repo_uuid = ?').get('project-uuid')
    ).toEqual({ n: 0 });
  });

  it('still refuses archiving when a working copy is dirty and releases the mutation lease', async () => {
    const f = await setupWorkspaceFixture('lock-order-dirty');
    const notePath = join(f.repoPath, 'notes.txt');
    const snapshot = await f.documents.execute({
      target: { path: notePath },
      operation: {
        kind: 'inspect',
        offset: 0,
        limit: 2000,
        rowOffset: 0,
        rowLimit: 20,
        columnOffset: 0,
        columnLimit: 20,
      },
    });
    await f.documents.execute({
      target: { documentId: snapshot.documentId },
      expectedRevision: snapshot.revision,
      operation: { kind: 'replace-string', oldText: 'original notes', newText: 'unsaved edit' },
    });

    await expect(
      f.transitionLifecycle({ action: 'archive-by-path', repoPath: f.repoPath })
    ).rejects.toThrow('DIRTY_FILE_DRAFT');

    expect(
      f.db.prepare('SELECT archived_at FROM workspaces WHERE path = ?').get(f.repoPath)
    ).toEqual({ archived_at: null });

    const release = await acquireWorkspaceSyncMutationLease(f.repoPath);
    release();
  });
});
