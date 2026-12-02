// @vitest-environment node
import { createHash } from 'node:crypto';
import { mkdir, writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFileTestDb } from './__tests__/test-db';
import { ensureSchema } from './schema';
import { registerAdmittedProjectRoot } from './admitted-project-roots';
import {
  prepareLooseCatalogFiles,
  bindPreparedCatalogFiles,
  takePreparedCatalogFile,
  releasePreparedCatalogFiles,
} from './prepared-loose-catalog-files';
import { withCatalogFileSource } from './catalog-file-source-retention';
import { registerWorkspaceFileInDb } from './catalog-entity-registration';
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', getVersion: () => 'test' },
  ipcMain: { handle: vi.fn() },
  dialog: { showErrorBox: vi.fn() },
}));
let profile: ReturnType<typeof createFileTestDb>, root: string;
beforeEach(async () => {
  profile = createFileTestDb('prepared-loose-files');
  root = join(profile.tmpDir, 'project');
  await mkdir(root);
  ensureSchema(profile.db, profile.dbPath);
  profile.db
    .prepare("INSERT INTO workspaces(id,path,name,created_at) VALUES(1,?,'Test project',1)")
    .run(root);
  registerAdmittedProjectRoot(root);
});
afterEach(() => profile.cleanup());
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

describe('prepared catalog discovery', () => {
  it('publishes real bytes and the same canonical entity inside the ordinary guarded transaction', async () => {
    const path = join(root, 'reads.fastq');
    const bytes = '@example\nAAAA\n+\nIIII\n';
    await writeFile(path, bytes);
    const assertCurrent = () => {
      if (profile.db.inTransaction) throw new Error('Uncommitted authority read');
    };
    const batch = await prepareLooseCatalogFiles(
      profile.db,
      root,
      new AbortController().signal,
      assertCurrent
    );
    bindPreparedCatalogFiles('current-owner', batch);
    try {
      expect(
        takePreparedCatalogFile(profile.db, 'wrong-owner', root, path, 'fastq')
      ).toBeUndefined();
      expect(
        takePreparedCatalogFile(profile.db, 'current-owner', root + '-changed', path, 'fastq')
      ).toBeUndefined();
      const prepared = takePreparedCatalogFile(profile.db, 'current-owner', root, path, 'fastq');
      expect(prepared).toBeDefined();
      const input = {
        path,
        workspaceRoot: root,
        fileKind: 'fastq',
        entityType: 'sequence',
      } as const;
      const row = await withCatalogFileSource(
        profile.db,
        input,
        (contentHash) => registerWorkspaceFileInDb(profile.db, { ...input, contentHash }),
        (row) => row.id,
        assertCurrent,
        prepared
      );
      const source = profile.db
        .prepare(
          'SELECT entity_id,workspace_id,manifest_json,status FROM retained_file_source_revisions WHERE source_path=?'
        )
        .get(path) as {
        entity_id: string;
        workspace_id: number;
        manifest_json: string;
        status: string;
      };
      expect(source).toMatchObject({ entity_id: row.id, workspace_id: 1, status: 'committed' });
      expect(JSON.parse(source.manifest_json).members[0].sha256).toBe(hash(bytes));
      expect(
        takePreparedCatalogFile(profile.db, 'current-owner', root, path, 'fastq')
      ).toBeUndefined();
    } finally {
      releasePreparedCatalogFiles('current-owner');
    }
  });

  it('discards private bytes when the registered project changes before catalog publication', async () => {
    const path = join(root, 'reads.fastq');
    await writeFile(path, '@example\nAAAA\n+\nIIII\n');
    const batch = await prepareLooseCatalogFiles(
      profile.db,
      root,
      new AbortController().signal,
      () => {}
    );
    bindPreparedCatalogFiles('changed-owner', batch);
    try {
      profile.db.prepare('UPDATE workspaces SET path=? WHERE id=1').run(root + '-other');
      expect(() =>
        takePreparedCatalogFile(profile.db, 'changed-owner', root, path, 'fastq')
      ).toThrow();
      expect(
        profile.db
          .prepare(
            'SELECT COUNT(*) AS total FROM retained_file_source_revisions WHERE source_path=?'
          )
          .get(path)
      ).toEqual({ total: 0 });
    } finally {
      releasePreparedCatalogFiles('changed-owner');
    }
  });
  it('keeps separately owned nested sources outside the parent preparation', async () => {
    const nested = join(root, 'child');
    await mkdir(nested);
    const path = join(nested, 'reads.fastq');
    await writeFile(path, '@local\nAAAA\n+\nIIII\n');
    profile.db
      .prepare("INSERT INTO workspaces(id,path,name,created_at) VALUES(2,?,'Child',1)")
      .run(nested);
    registerAdmittedProjectRoot(nested);
    const batch = await prepareLooseCatalogFiles(
      profile.db,
      root,
      new AbortController().signal,
      () => {}
    );
    try {
      expect(batch.files.has(path)).toBe(false);
    } finally {
      batch.discard();
    }
  });

  it('removes private copies without catalog or cache publication on cancellation', async () => {
    const path = join(root, 'reads.fastq');
    await writeFile(path, '@local\nAAAA\n+\nIIII\n');
    const controller = new AbortController();
    const batch = await prepareLooseCatalogFiles(profile.db, root, controller.signal, () => {});
    bindPreparedCatalogFiles('cancelled', batch);
    try {
      expect(batch.files.has(path)).toBe(true);
      controller.abort();
      expect(() => takePreparedCatalogFile(profile.db, 'cancelled', root, path, 'fastq')).toThrow();
    } finally {
      releasePreparedCatalogFiles('cancelled');
    }
    expect(await readdir(join(profile.tmpDir, 'retained-file-blobs'))).toEqual([]);
    expect(
      profile.db
        .prepare('SELECT COUNT(*) AS total FROM retained_file_source_revisions WHERE source_path=?')
        .get(path)
    ).toEqual({ total: 0 });
  });
});
