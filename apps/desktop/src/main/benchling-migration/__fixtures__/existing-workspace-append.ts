import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, vi } from 'vitest';
import { createTestDb } from '../../__tests__/test-db';
import { ensureSchema } from '../../schema';
import { workspaceMutationWaiterCountForTest } from '../../workspace-sync-mutation-lease';
import type { MigrationRun } from '../../../shared/benchling-migration';
import { LocalBenchlingMigrationCoordinator } from '../coordinator';
import { MigrationStore } from '../store';
import { buildSyntheticNativeExportZip } from './native-export-zip-fixture';

export function createAppendFixture(cleanup: Array<() => void>) {
  const root = mkdtempSync(join(tmpdir(), 'dna2393-append-quiescent-'));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  writeFileSync(join(workspace, 'Keep.txt'), 'Unrelated scientific source α 007');
  const zip = join(root, 'source.zip');
  writeFileSync(
    zip,
    buildSyntheticNativeExportZip([
      {
        path: 'Notebook (etr_contract01)/entry.html',
        bytes: '<html><body><h1>Test</h1><p>α 007</p></body></html>',
      },
    ]).bytes
  );
  const db = createTestDb();
  cleanup.push(() => db.close());
  ensureSchema(db, ':memory:');
  db.prepare("INSERT INTO workspaces(id,name,path,created_at) VALUES(7,'Existing',?,1)").run(
    workspace
  );
  const migrationDb = createTestDb();
  cleanup.push(() => migrationDb.close());
  const store = new MigrationStore(migrationDb);
  const openStore = vi.fn(() => store);
  const append = vi.fn(async (run: MigrationRun) => run);
  const coordinator = new LocalBenchlingMigrationCoordinator({
    globalDb: db,
    managedRootDir: root,
    openStore,
    appendWorkspaceExports: append,
    renderValidator: async () => [],
    discardWorkspace: async () => undefined,
  });
  return { root, workspace, zip, db, store, openStore, append, coordinator };
}

export function startAppend(f: ReturnType<typeof createAppendFixture>, signal?: AbortSignal) {
  const state:
    | { kind: 'pending' }
    | { kind: 'resolved'; value: unknown }
    | { kind: 'rejected'; error: unknown } = { kind: 'pending' };
  const box: {
    state:
      | typeof state
      | { kind: 'resolved'; value: unknown }
      | { kind: 'rejected'; error: unknown };
  } = { state };
  const promise = Reflect.apply(f.coordinator.importLocalBundleToWorkspace, f.coordinator, [
    f.zip,
    7,
    undefined,
    { signal },
  ]);
  void promise.then(
    (value: unknown) => {
      box.state = { kind: 'resolved', value };
    },
    (error: unknown) => {
      box.state = { kind: 'rejected', error };
    }
  );
  return { box, promise };
}

export async function expectAppendQueued(
  f: ReturnType<typeof createAppendFixture>,
  pending: ReturnType<typeof startAppend>
) {
  await vi.waitFor(
    () => {
      expect(pending.box.state.kind).toBe('pending');
      expect(workspaceMutationWaiterCountForTest(f.workspace)).toBe(1);
    },
    { timeout: 1500, interval: 5 }
  );
  expect(f.openStore).not.toHaveBeenCalled();
  expect(f.append).not.toHaveBeenCalled();
  expect(readdirSync(f.workspace)).toEqual(['Keep.txt']);
  expect(readFileSync(join(f.workspace, 'Keep.txt'), 'utf8')).toBe(
    'Unrelated scientific source α 007'
  );
}
