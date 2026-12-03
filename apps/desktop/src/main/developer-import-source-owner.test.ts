/** @vitest-environment node */
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
  dialog: { showErrorBox: vi.fn() },
  app: { getPath: () => '/tmp', getVersion: () => '1.0.0', on: vi.fn(), exit: vi.fn() },
  BrowserWindow: { getAllWindows: () => [] },
}));
vi.mock('../shared/developer-import-sources', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../shared/developer-import-sources')>()),
  configuredDeveloperImportSourceRoots: () => ['/development/test-fixtures'],
}));

import { createTestDb } from './__tests__/test-db';
import { ensureSchema } from './schema';
import { ensureWorkspaceOwnerInDb } from './catalog-projection-commands';

let db: Database.Database;
beforeEach(() => {
  db = createTestDb();
  ensureSchema(db, ':memory:');
  db.prepare('INSERT INTO settings(key,value,updated_at) VALUES(?,?,?)').run(
    'developer-import-source-roots',
    JSON.stringify(['/development/remembered-source']),
    Date.now()
  );
});
afterEach(() => db.close());

describe('developer import-source project owners', () => {
  it.each([
    ['configured', '/development/test-fixtures/registry-import-source'],
    ['remembered', '/development/remembered-source'],
    ['remembered descendant', '/development/remembered-source/package-folder'],
  ])('refuses to register a %s developer source as a project', (_policy, root) => {
    for (const access of [undefined, 'reference', 'writable'] as const)
      expect(() => ensureWorkspaceOwnerInDb(db, root, access, { recordOpen: true })).toThrow(
        'A developer import source cannot be registered as a project. Import a copy instead.'
      );
    expect(db.prepare('SELECT path FROM workspaces').all()).toEqual([]);
  });

  it('still registers a neighboring project outside every developer source', () => {
    const id = ensureWorkspaceOwnerInDb(db, '/development/remembered-source-copy');
    expect(db.prepare('SELECT id,path FROM workspaces').all()).toEqual([
      { id, path: '/development/remembered-source-copy' },
    ]);
  });
});
