// @vitest-environment node
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, lstatSync } from 'node:fs';
import { mkdir, readFile, writeFile, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFileTestDb } from './__tests__/test-db';
import { ensureSchema } from './schema';
import { createNativeCatalogDatabase } from './native-catalog-repository';
import { MolecularDocumentLibrary } from './molecular-document-library';
import { molecularDocumentFixture } from '../test/fixtures/molecular-documents';
import { TrackViewLibrary } from './track-view-library';
import { preparedTrackViewFixture } from '../test/fixtures/prepared-track-view';

import {
  captureSavedFileSource,
  prepareSavedFileSource,
  recordSavedFilePublicationWitness,
  recoverPendingSavedFileSources,
  listSavedFileVersions,
  restoreSavedFileSource,
} from './saved-file-sources';
import { createNativeWorkspaceCommands } from './native-workspace-commands';
import { runSavedFileSourceCommand } from './saved-file-source-command';
import { writeWithBoundFileRetention } from './saved-file-publication';
import { registerAdmittedProjectRoot } from './admitted-project-roots';
import { receiveWorkspaceSyncBlob } from './workspace-sync-blob-cache';

vi.mock('./features/reference-assets', async () => ({
  bindPreparedTrackViewReference: (await import('../test/fixtures/prepared-track-view')).bindFixtureReference,
}));

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', getVersion: () => 'test' },
  ipcMain: { handle: vi.fn() },
  dialog: { showErrorBox: vi.fn() },
}));
let profile: ReturnType<typeof createFileTestDb>, root: string;
beforeEach(async () => {
  profile = createFileTestDb('retained-source');
  root = join(profile.tmpDir, 'project');
  await mkdir(root);
  ensureSchema(profile.db, profile.dbPath);
  profile.db
    .prepare("INSERT INTO workspaces(id,path,name,created_at) VALUES(1,?,'Test project',1)")
    .run(root);
  registerAdmittedProjectRoot(root);
});
afterEach(() => {
  profile.cleanup();
});
const hash = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
const store = { db: () => profile.db };
const native = () =>
  createNativeWorkspaceCommands({
    db: () => profile.db,
    readableRoots: () => [root],
    writableRoots: () => [root],
    captureWorkspace: () => () => {},
    assertFileSaved: async () => {},
  });

describe('native retained source recovery', () => {
  it('recovers every published molecular document and personal Track view revision after working files are moved or removed', async () => {
    const mol = await molecularDocumentFixture();
    const { MOLECULAR_DOCUMENT_SUFFIX } = await import('../shared/molecular-document');
    const target = { workspaceRoot: root, path: join(root, 'one' + MOLECULAR_DOCUMENT_SUFFIX) };
    const molecules = new MolecularDocumentLibrary(store);
    const first = await molecules.save({
      document: mol,
      destination: target,
      expectedRevision: null,
    });
    const before = await readFile(target.path);
    await molecules.save({
      document: { ...mol, name: 'Second name' },
      destination: target,
      expectedRevision: first.revision,
    });
    const after = await readFile(target.path);
    await rename(target.path, join(root, 'external-move'));
    const entityId = 'ws1::' + mol.id.split('::').at(-1);
    const commands = native();
    const result = await commands.savedFileSource({
      project: 'Test project',
      operation: { kind: 'versions', entityId },
    });
    if (!('versions' in result)) throw new Error('Missing versions');
    expect(result.versions).toHaveLength(2);
    for (const [idx, bytes] of [after, before].entries()) {
      const rel = 'restored-' + idx + MOLECULAR_DOCUMENT_SUFFIX;
      await commands.savedFileSource({
        project: 'Test project',
        operation: {
          kind: 'restore',
          entityId,
          revisionId: result.versions[idx].id,
          destination: rel,
        },
      });
      expect(await readFile(join(root, rel))).toEqual(bytes);
    }
    const occupied = join(root, 'occupied');
    await writeFile(occupied, 'user-created');
    await expect(
      commands.savedFileSource({
        project: 'Test project',
        operation: {
          kind: 'restore',
          entityId,
          revisionId: result.versions[0].id,
          destination: 'occupied',
        },
      })
    ).rejects.toThrow();
    expect(await readFile(occupied, 'utf8')).toBe('user-created');
    const personal = join(profile.tmpDir, 'Track views'),
      views = new TrackViewLibrary(personal, store);
    const saved = await views.save({ document: preparedTrackViewFixture(), expectedRevision: null });
    const viewOriginal = await readFile(saved.path);
    await views.save({
      document: { ...saved.document, name: 'Later' },
      expectedRevision: saved.revision,
    });
    await rm(saved.path);
    const request = {
      workspaceRoot: null,
      operation: { kind: 'versions' as const, entityId: saved.document.id },
    };
    const scoped = { workspaceId: null, root: personal, assertCurrent: () => {} };
    const versions = await runSavedFileSourceCommand(profile.db, request, scoped);
    if (!('versions' in versions)) throw new Error('Missing personal revisions');
    expect(versions.versions).toHaveLength(2);
    await runSavedFileSourceCommand(
      profile.db,
      {
        ...request,
        operation: {
          kind: 'restore',
          entityId: saved.document.id,
          revisionId: versions.versions[1].id,
          destination: 'recovered.json',
        },
      },
      scoped
    );
    expect(await readFile(join(personal, 'recovered.json'))).toEqual(viewOriginal);
  });
  it('registers a discovered sequence from its retained digest and rejects a replaced discovery', async () => {
    const { discoverWorkspaceArtifacts } = await import('./workspace-artifact-discovery');
    const source = join(root, 'sample.fasta');
    const bytes = Buffer.from('>sample\nACGT\n');
    await writeFile(source, bytes);
    const discover = async () => {
      const result = await discoverWorkspaceArtifacts({
        rootPath: root,
        knownFiles: [],
        deferNewSequenceHashes: true,
      });
      const candidate = result.catalogProjection!.candidates.find((item) => item.path === source)!;
      expect(candidate.contentHash).toBeNull();
      expect(candidate.discoveryRevision).toBeTruthy();
      return candidate;
    };
    const catalog = createNativeCatalogDatabase(profile.db, { assertCurrent: () => {} });
    const stale = await discover();
    const replacement = join(root, 'replacement');
    await writeFile(replacement, bytes);
    await rename(replacement, source);
    await expect(catalog.registerWorkspaceFile({ ...stale, workspaceRoot: root })).rejects.toThrow(
      /changed after workspace discovery/
    );
    expect(
      profile.db
        .prepare('SELECT COUNT(*) AS n FROM retained_file_source_revisions WHERE source_path=?')
        .get(source)
    ).toEqual({ n: 0 });
    const current = await discover();
    const blobDirectory = join(profile.tmpDir, 'retained-file-blobs', hash(bytes).slice(0, 2));
    await mkdir(blobDirectory, { recursive: true });
    await writeFile(join(blobDirectory, hash(bytes)), 'damaged cache');
    const row = await catalog.registerWorkspaceFile({ ...current, workspaceRoot: root });
    expect(
      profile.db.prepare('SELECT content_hash FROM catalog_entity_files WHERE path=?').get(source)
    ).toEqual({ content_hash: 'sha256:' + hash(bytes) });
    await rm(source);
    const destination = join(root, 'restored.fasta');
    await restoreSavedFileSource(profile.db, {
      workspaceId: row.workspace_id,
      entityId: row.id,
      destination,
    });
    expect(await readFile(destination)).toEqual(bytes);
  });

  it('retains catalog imports, raw replacements and appends; rejects stale candidate promotion and can recover an older verified cache blob', async () => {
    const db = profile.db,
      catalog = createNativeCatalogDatabase(db, { assertCurrent: () => {} });
    const source = join(root, 'experiment.dat'),
      binary = Buffer.from([0xff, 0, 0x9a, 1]);
    await writeFile(source, binary);
    const row = await catalog.registerWorkspaceFile({
      workspaceRoot: root,
      path: source,
      contentHash: 'sha256:' + hash(binary),
      entityType: 'file',
      fileKind: 'file',
    });
    const owner = { workspaceId: 1, entityId: row.id },
      versions = () => listSavedFileVersions(db, { ...owner, limit: 20, offset: 0 });
    expect(versions().versions).toHaveLength(1);
    const firstVersion = versions().versions[0].id;
    for (const update of [
      'DELETE FROM retained_file_source_revisions WHERE id=?',
      "UPDATE retained_file_source_revisions SET source_path='/changed' WHERE id=?",
      'INSERT OR REPLACE INTO retained_file_source_revisions SELECT * FROM retained_file_source_revisions WHERE id=?',
    ])
      expect(() => db.prepare(update).run(firstVersion)).toThrow();
    expect(versions().versions[0].id).toBe(firstVersion);

    await writeWithBoundFileRetention(db, { path: source, content: 'edit' }, () =>
      writeFile(source, 'edit')
    );
    await writeWithBoundFileRetention(db, { path: source, content: ' more', append: true }, () =>
      writeFile(source, ' more', { flag: 'a' })
    );
    expect(versions().versions).toHaveLength(3);
    const candidate = await prepareSavedFileSource(db, {
      ...owner,
      path: source,
      members: [{ relativePath: '', bytes: Buffer.from('never written') }],
    });
    await recoverPendingSavedFileSources(db, { workspaceId: 1 });
    expect(versions().versions.map((v) => v.id)).not.toContain(candidate.id);
    await writeFile(source, 'never written');
    await recoverPendingSavedFileSources(db, { workspaceId: 1 });
    expect(versions().versions.map((v) => v.id)).not.toContain(candidate.id);
    const staged = join(root, 'file-to-publish');
    await writeFile(staged, 'never written');
    recordSavedFilePublicationWitness(db, candidate, staged);
    await rename(staged, source);
    await recoverPendingSavedFileSources(db, { workspaceId: 1 });
    expect(versions().versions[0].id).toBe(candidate.id);
    await rm(source);
    await restoreSavedFileSource(db, {
      ...owner,
      revisionId: versions().versions.at(-1)!.id,
      destination: source,
    });
    expect(await readFile(source)).toEqual(binary);
    const legacy = 'legacy-' + row.id,
      cache = Buffer.from('known archived source');
    db.prepare(
      "INSERT INTO catalog_entities(id,workspace_id,name,type,locator,storage_type,status,created_at,updated_at) VALUES(?,1,'Legacy','file',?,'file','active',1,1)"
    ).run(legacy, 'file://' + join(root, 'legacy.dat'));
    db.prepare(
      "INSERT INTO catalog_entity_files(id,entity_id,workspace_id,path,file_kind,content_hash,status,created_at,updated_at) VALUES(?,?,1,?,'file',?,'missing',1,1)"
    ).run(legacy, legacy, join(root, 'legacy.dat'), 'sha256:' + hash(cache));
    await receiveWorkspaceSyncBlob(
      [cache],
      { sha256: hash(cache), sizeBytes: cache.length },
      { cacheRoot: join(profile.tmpDir, 'workspace-sync', 'blobs') }
    );
    const historicalPath = join(root, 'legacy-version.dat');
    db.prepare(
      "INSERT INTO catalog_entity_files(id,entity_id,workspace_id,path,file_kind,content_hash,status,created_at,updated_at) VALUES(?,?,1,?,'file',?,'historical',1,1)"
    ).run('archived-' + row.id, row.id, historicalPath, 'sha256:' + hash(cache));
    const withHistorical = await native().savedFileSource({
      project: root,
      operation: { kind: 'versions', entityId: row.id },
    });
    expect('versions' in withHistorical && withHistorical.versions).toHaveLength(5);
    expect(versions().versions[0].id).toBe(candidate.id);
    await native().savedFileSource({
      project: root,
      operation: {
        kind: 'restore',
        entityId: row.id,
        revisionId: versions().versions.at(-1)!.id,
        destination: 'historical-cache.dat',
      },
    });
    expect(await readFile(join(root, 'historical-cache.dat'))).toEqual(cache);
    const result = await native().savedFileSource({
      project: root,
      operation: { kind: 'versions', entityId: legacy },
    });
    expect('versions' in result && result.versions.length).toBe(1);
    await restoreSavedFileSource(db, {
      workspaceId: 1,
      entityId: legacy,
      destination: join(root, 'from-cache'),
    });
    expect(await readFile(join(root, 'from-cache'))).toEqual(cache);
  });
  it('resumes a partial package privately and atomically claims a still-empty destination', async () => {
    const source = join(root, 'original-package'),
      dest = join(root, 'restored-package');
    await mkdir(source);
    await writeFile(join(source, 'first.txt'), 'first');
    await writeFile(join(source, 'second.txt'), 'second');
    const owner = { workspaceId: 1, entityId: 'resumable-package' };
    const saved = await captureSavedFileSource(profile.db, { ...owner, path: source });
    await rm(source, { recursive: true });
    const operations = join(profile.tmpDir, 'retained-file-blobs', '.restore-operations');
    const stage = () => {
      if (!existsSync(operations)) return;
      const json = readdirSync(operations).find((member) => member.endsWith('.json'));
      if (!json) return;
      return (JSON.parse(readFileSync(join(operations, json), 'utf8')) as { stage: string }).stage;
    };
    await expect(
      restoreSavedFileSource(profile.db, {
        ...owner,
        destination: dest,
        assertCurrent: () => {
          const current = stage();
          if (
            current &&
            existsSync(join(current, 'package', 'first.txt')) &&
            !existsSync(join(current, 'package', 'second.txt'))
          )
            throw new Error('Interrupted after the first member');
        },
      })
    ).rejects.toThrow('Interrupted after the first member');
    expect(existsSync(dest)).toBe(false);
    const partial = stage()!;
    expect(await readFile(join(partial, 'package', 'first.txt'), 'utf8')).toBe('first');
    const { parseCatalogFileBindingRequest } = await import('../shared/catalog-binding');
    expect(() =>
      parseCatalogFileBindingRequest({
        path: join(partial, 'package', 'first.txt'),
        entityId: owner.entityId,
      })
    ).toThrow(/restored|restor/i);
    const { discoverWorkspaceArtifacts } = await import('./workspace-artifact-discovery');
    expect(
      (await discoverWorkspaceArtifacts({ rootPath: root, knownFiles: [] })).catalogProjection
        ?.candidates
    ).toEqual([]);

    await mkdir(dest);
    const empty = lstatSync(dest).ino;
    await expect(
      restoreSavedFileSource(profile.db, { ...owner, destination: dest })
    ).rejects.toThrow(/occupied/);
    expect(lstatSync(dest).ino).toBe(empty);
    await rm(dest, { recursive: true });
    let racing: number | undefined;
    await expect(
      restoreSavedFileSource(profile.db, {
        ...owner,
        destination: dest,
        assertCurrent: () => {
          if (!racing && existsSync(join(partial, 'package', 'second.txt'))) {
            mkdirSync(dest);
            racing = lstatSync(dest).ino;
          }
        },
      })
    ).rejects.toThrow();
    expect(lstatSync(dest).ino).toBe(racing);
    expect(readdirSync(dest)).toEqual([]);
    await rm(dest, { recursive: true });
    expect(await restoreSavedFileSource(profile.db, { ...owner, destination: dest })).toEqual(
      saved
    );
    expect(readdirSync(dest).sort()).toEqual(['first.txt', 'second.txt']);
    expect(await readFile(join(dest, 'first.txt'), 'utf8')).toBe('first');
    expect(await readFile(join(dest, 'second.txt'), 'utf8')).toBe('second');
    expect(existsSync(partial)).toBe(false);
    expect(readdirSync(operations)).toEqual([]);
  });
  it('restores complete independent directories and rejects a damaged retained blob', async () => {
    const source = join(root, 'package');
    await mkdir(join(source, 'assets'), { recursive: true });
    await mkdir(join(source, 'empty'));
    await writeFile(join(source, 'doc.json'), '{}');
    await writeFile(join(source, 'assets', 'attachment.bin'), Buffer.alloc(2_600_000, 0xa4));
    const owner = { workspaceId: 1, entityId: 'package-id' };
    await captureSavedFileSource(profile.db, { ...owner, path: source });
    await rm(source, { recursive: true });
    const destination = join(root, 'restored');
    await restoreSavedFileSource(profile.db, { ...owner, destination });
    expect((await stat(join(destination, 'empty'))).isDirectory()).toBe(true);
    expect(hash(await readFile(join(destination, 'assets', 'attachment.bin')))).toBe(
      hash(Buffer.alloc(2_600_000, 0xa4))
    );
    const sha = hash('{}'),
      blob = join(profile.tmpDir, 'retained-file-blobs', sha.slice(0, 2), sha);
    await rm(blob);
    await writeFile(blob, 'damaged');
    await expect(
      restoreSavedFileSource(profile.db, { ...owner, destination: join(root, 'wrong') })
    ).rejects.toThrow();
    await expect(stat(join(root, 'wrong'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
