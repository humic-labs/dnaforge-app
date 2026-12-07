// @vitest-environment node

import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
  app: { getPath: () => '/tmp', getVersion: () => 'test' },
}));

import { createTestDb } from './__tests__/test-db';
import { ensureSchema } from './schema';
import { createNativeFileDocuments } from './native-file-documents';
import { NativeDocumentDispatcher } from './native-document-dispatcher';
import { registerCatalogEntityInDb } from './catalog-entity-registration';
import { bindCatalogEntityFileInDb } from './catalog-file-binding';
import { stageExistingFileSource } from './saved-file-sources';
import { runWorkspaceFileTrash } from './workspace-file-trash';
import { workspaceEntityOwnsPath } from './saved-entity-file-retention';
import { MANAGED_WORKSPACE_MARKER } from '../shared/workspace-git-types';

const bytes = 'Native recovery α\r\nExact second line\r\n';
const inspect = {
  kind: 'inspect' as const,
  offset: 0,
  limit: 2000,
  rowOffset: 0,
  rowLimit: 20,
  columnOffset: 0,
  columnLimit: 20,
};
let db: Database.Database;
let directory: string;
let root: string;
let profile: string;

beforeEach(async () => {
  directory = await realpath(await mkdtemp(join(tmpdir(), 'saved-entity-retention-')));
  root = join(directory, 'project');
  profile = join(directory, 'profile');
  await mkdir(join(root, '.git'), { recursive: true });
  db = createTestDb();
  ensureSchema(db, ':memory:');
  db.prepare('INSERT INTO workspaces(id,name,path,created_at) VALUES(7,?,?,1)').run('Files', root);
});
afterEach(async () => {
  db.close();
  await rm(directory, { recursive: true, force: true });
});

const owns = (path: string) => workspaceEntityOwnsPath(db, root, path);

async function trash(path: string) {
  const inspected = await runWorkspaceFileTrash({ kind: 'inspect', workspaceRoot: root, path });
  if (inspected.kind !== 'inspect') throw new Error('Expected source inspection');
  return runWorkspaceFileTrash(
    { kind: 'trash', workspaceRoot: root, path, expectedRevision: inspected.source.revision },
    undefined,
    undefined,
    undefined,
    owns
  );
}

async function onlyEntry() {
  const listed = await runWorkspaceFileTrash({ kind: 'list', workspaceRoot: root });
  if (listed.kind !== 'list' || listed.entries.length !== 1)
    throw new Error(JSON.stringify(listed));
  return listed.entries[0];
}

it.each([true, false])(
  'moves a plain text file to Trash again after it was restored, opened and discarded (managed=%s)',
  async (managed) => {
    if (managed) {
      const uuid = '11111111-2222-4333-8444-555555555555';
      await writeFile(
        join(root, MANAGED_WORKSPACE_MARKER),
        JSON.stringify({ schema: 1, workspaceUuid: uuid })
      );
      db.prepare('UPDATE workspaces SET repo_uuid=? WHERE id=7').run(uuid);
    }
    const path = join(root, 'Recover this.txt');
    await writeFile(path, bytes);
    expect(await trash(path)).toMatchObject({ kind: 'trash', changed: true });
    const trashed = await onlyEntry();
    expect(
      await runWorkspaceFileTrash(
        {
          kind: 'restore',
          workspaceRoot: root,
          entryId: trashed.id,
          expectedRevision: trashed.revision,
        },
        undefined,
        undefined,
        undefined,
        owns
      )
    ).toMatchObject({ kind: 'restore', changed: true });

    const owner = createNativeFileDocuments({
      db: () => db,
      workspaceRoots: () => [root],
      writableWorkspaceRoots: () => [root],
      profileDirectory: () => profile,
    });
    const dispatcher = new NativeDocumentDispatcher({
      ordinary: owner,
      db: () => db,
      adapters: [],
    });
    try {
      await owner.completeLegacyMigration([]);
      const opened = await dispatcher.execute({ target: { path }, operation: inspect });
      const target = { documentId: opened.documentId };
      const draft = await dispatcher.execute({
        target,
        expectedRevision: opened.revision,
        operation: { kind: 'replace-text', from: 0, to: 0, text: 'draft ' },
      });
      await dispatcher.execute({
        target,
        expectedRevision: draft.revision,
        operation: { kind: 'discard' },
      });
      expect(await readFile(path, 'utf8')).toBe(bytes);

      expect(owns(path)).toBe(false);
      expect(await trash(path)).toMatchObject({ kind: 'trash', changed: true });
      expect(existsSync(path)).toBe(false);
      const entry = await onlyEntry();
      expect(
        await runWorkspaceFileTrash(
          {
            kind: 'purge',
            workspaceRoot: root,
            entryId: entry.id,
            expectedRevision: entry.revision,
          },
          undefined,
          undefined,
          undefined,
          owns
        )
      ).toMatchObject({ kind: 'purge', changed: true });
    } finally {
      await owner.close();
    }
  }
);

it('keeps refusing Trash for a file bound to a saved entity or retained for one', async () => {
  const report = join(root, 'Report.txt');
  await writeFile(report, 'Saved report\n');
  const entity = registerCatalogEntityInDb(db, {
    type: 'report',
    name: 'Report',
    locator: `file://${report}`,
    storageType: 'file',
    workspaceRoot: root,
  });
  bindCatalogEntityFileInDb(db, {
    entityId: entity.id,
    path: report,
    fileKind: 'text',
    workspaceRoot: root,
  });
  expect(await trash(report)).toMatchObject({ kind: 'failed', code: 'SAVED_ENTITY_CONTENT' });

  const source = join(root, 'Retained source.txt');
  await writeFile(source, 'Retained source bytes\n');
  (await stageExistingFileSource(db, source))({ workspaceId: 7, entityId: 'contact:retained' });
  expect(await trash(source)).toMatchObject({ kind: 'failed', code: 'SAVED_ENTITY_CONTENT' });
  expect(await readFile(report, 'utf8')).toBe('Saved report\n');
  expect(await readFile(source, 'utf8')).toBe('Retained source bytes\n');
});
