import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../auth/session-store', () => ({
  getActiveStoredSession: vi.fn(async () => null),
}));
import type Database from 'better-sqlite3';
import { createTestDb, openFileTestDb } from './test-db';
import { ensureSchema } from '../schema';
import { registerLimsEntityInDb } from '../lims';
import { bindCatalogEntityFileInDb } from '../catalog-file-binding';
import {
  buildPrimerArtifact,
  serializePrimerArtifact,
  readBoundPrimerArtifact,
} from '../../shared/primers/primer-artifact';
import {
  acquireWorkspaceMutationShared,
  acquireWorkspaceSyncMutationLease,
  workspaceMutationRootIdentity,
} from '../workspace-sync-mutation-lease';
import { workspaceMutationCapabilities } from '../ipc/workspace-mutation-capability';
import * as mutationLease from '../workspace-sync-mutation-lease';
import {
  NATIVE_WORKSPACE_MANIFEST_PATH,
  serializeNativeWorkspaceManifest,
} from '../../shared/native-workspace-manifest';

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }));

vi.mock('../ipc/path-allowlist', () => ({
  assertSafePath: vi.fn(async (path: string) => path),
  withSafeWritablePaths: vi.fn(
    async <T>(
      requests: readonly { path: string }[],
      operation: (paths: readonly string[]) => Promise<T>
    ) => operation(requests.map((request) => request.path))
  ),
}));

let testDb: Database.Database;
vi.mock('../ipc/database', () => ({ getDb: () => testDb }));

const materializeSpy = vi.fn();
vi.mock('../lims-export-sync', () => ({
  materializeLimsGitExportForWorkspaceIds: (...args: unknown[]) => materializeSpy(...args),
}));

const hoisted = vi.hoisted(() => ({
  forceThrow: null as Error | null,
  cleanupFails: false,
  manifestAckFails: false,
  afterMovePreparation: vi.fn(),
}));
vi.mock('../primer-file-move-intent', async (original) => {
  const actual = await original<typeof import('../primer-file-move-intent')>();
  return {
    ...actual,
    preparePrimerFileMove: async (...args: Parameters<typeof actual.preparePrimerFileMove>) => {
      const intent = await actual.preparePrimerFileMove(...args);
      hoisted.afterMovePreparation();
      return intent;
    },
  };
});
vi.mock('../native-workspace-manifest-mutations', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../native-workspace-manifest-mutations')>();
  return {
    ...actual,
    writeMovedNativeWorkspaceManifest: async (
      move: Parameters<typeof actual.writeMovedNativeWorkspaceManifest>[0]
    ) => {
      await actual.writeMovedNativeWorkspaceManifest(move);
      if (hoisted.manifestAckFails) throw new Error('injected manifest acknowledgement failure');
    },
    completeNativeWorkspaceManifestMove: async (
      move: Parameters<typeof actual.completeNativeWorkspaceManifestMove>[0]
    ) => {
      if (hoisted.cleanupFails) throw new Error('injected journal cleanup failure');
      return actual.completeNativeWorkspaceManifestMove(move);
    },
  };
});
vi.mock('../workspace-relocate', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../workspace-relocate')>();
  return {
    ...actual,
    relocateWorkspaceFileRefsInDb: (
      db: Database.Database,
      input: Parameters<typeof actual.relocateWorkspaceFileRefsInDb>[1]
    ) => {
      if (hoisted.forceThrow) throw hoisted.forceThrow;
      return actual.relocateWorkspaceFileRefsInDb(db, input);
    },
  };
});

import {
  relocateEntityFile,
  relinkMovedEntityFile,
  retryRelocationDelivery,
} from '../ipc/workspace-relocate';
import { createWorkspaceRelocationTestOwner } from './workspace-relocate-fixture';
import { ScientificObjectStore } from '../scientific-object-store';
import { submitScientificWorkspace } from '../scientific-workspace-service';
import * as scientificDelivery from '../scientific-object-materializer';
import { parseResourceId } from '@waypoint/workspace-revisions';
import { installNativeDocumentTestProfile } from './native-document-profile-fixture';

installNativeDocumentTestProfile();

const HASH = (c: string) => `sha256:${c.repeat(64)}`;
const fileSeq = (relPath: string) => ({
  mode: 'file' as const,
  relPath,
  topology: 'circular' as const,
  length: 10,
  contentHash: HASH('a'),
  sourceFormat: 'gb' as const,
});
const seedCatalogFile = (db: Database.Database, path: string, portableId?: string): void => {
  db.prepare(
    `INSERT INTO catalog_entities
       (id, type, name, locator, storage_type, status, metadata, created_at, updated_at)
     VALUES (?, 'file', ?, ?, 'file', 'active', ?, 0, 0)`
  ).run(
    `ce-${path}`,
    path.split('/').pop(),
    `file://${path}`,
    portableId
      ? JSON.stringify({
          portableId,
          placement: { kind: 'file', relativePath: path.split('/').pop(), fileKind: 'genbank' },
        })
      : null
  );
  db.prepare(
    `INSERT INTO catalog_entity_files (id, entity_id, workspace_id, path, file_kind, status, created_at, updated_at)
     VALUES (?, ?, 1, ?, 'genbank', 'current', 0, 0)`
  ).run(`cf-${path}`, `ce-${path}`, path);
};
const seedIndexed = (db: Database.Database, path: string): number => {
  const fi = db
    .prepare(
      `INSERT INTO indexed_files (workspace_id, path, name, extension, indexed_at) VALUES (1, ?, ?, 'gb', 0)`
    )
    .run(path, path.split('/').pop());
  return Number(fi.lastInsertRowid);
};
const catalogPath = (db: Database.Database, oldPath: string) =>
  (
    db.prepare(`SELECT path FROM catalog_entity_files WHERE id=?`).get(`cf-${oldPath}`) as {
      path: string;
    }
  ).path;
const catalogMetadata = (db: Database.Database, oldPath: string) =>
  JSON.parse(
    (
      db.prepare(`SELECT metadata FROM catalog_entities WHERE id=?`).get(`ce-${oldPath}`) as {
        metadata: string;
      }
    ).metadata
  ) as Record<string, unknown>;
const limsRelPath = (db: Database.Database, id: string) =>
  JSON.parse(
    (db.prepare(`SELECT fields FROM lims_entity WHERE id=?`).get(id) as { fields: string }).fields
  ).sequence.relPath as string;

function writeNativeManifest(workspaceRoot: string, relativePath: string): void {
  const manifestPath = join(workspaceRoot, NATIVE_WORKSPACE_MANIFEST_PATH);
  mkdirSync(join(workspaceRoot, '.forge'), { recursive: true });
  writeFileSync(
    manifestPath,
    serializeNativeWorkspaceManifest({
      schema: 'dnaforge.native-workspace-manifest.v2',
      entities: [
        {
          id: 'sequence-portable',
          type: 'sequence',
          name: 'Portable sequence',
          placement: { kind: 'file', relativePath, fileKind: 'genbank' },
        },
      ],
      links: [],
    })
  );
}

describe('relocateEntityFile IPC orchestration', () => {
  let ws: string;
  let oldPath: string;
  let newPath: string;

  beforeEach(() => {
    hoisted.forceThrow = null;
    hoisted.cleanupFails = false;
    hoisted.manifestAckFails = false;
    hoisted.afterMovePreparation.mockReset();
    materializeSpy.mockClear();
    testDb = createTestDb();
    testDb.pragma('foreign_keys = ON');
    ensureSchema(testDb, ':memory:');
    ws = mkdtempSync(join(tmpdir(), 'reloc-ipc-'));
    testDb.prepare(`INSERT INTO workspaces (id,name,path,created_at) VALUES (1,'W',?,0)`).run(ws);
    oldPath = join(ws, 'old.gb');
    newPath = join(ws, 'moved.gb');
    writeFileSync(oldPath, 'LOCUS old\n//\n');
  });

  afterEach(() => {
    testDb.close();
  });

  async function savedPrimer({ indirect = false, enroll = true } = {}) {
    const id = randomUUID();
    const path = join(ws, 'primers', 'registered.primer.json');
    mkdirSync(join(ws, 'primers'));
    const artifact = await buildPrimerArtifact({
      id,
      catalogNumber: 'P001',
      name: 'Registered primer',
      sequence: 'ACGTACGTACGT',
      workspaceRoot: ws,
      artifactPath: path,
      source: 'manual',
      now: 100,
      ...(indirect
        ? {
            binding: {
              id: randomUUID(),
              targetDocumentId: randomUUID(),
              targetFilePath: oldPath,
              targetLength: 100,
              targetTopology: 'linear' as const,
              targetFileContentHash: HASH('a'),
              targetNormalizedSequenceHash: HASH('b'),
              start: 0,
              end: 12,
              strand: 1 as const,
            },
          }
        : {}),
    });

    const bytes = indirect
      ? JSON.stringify({
          ...artifact,
          bindings: artifact.bindings.map((binding) => ({
            ...binding,
            target: { ...binding.target, workspaceRelativePath: 'old.gb' },
          })),
        })
      : serializePrimerArtifact(artifact);
    writeFileSync(path, bytes);
    const entity = registerLimsEntityInDb(testDb, {
      id,
      workspaceId: 1,
      kind: 'oligo',
      name: 'Registered primer',
      fields: {
        sequence: { mode: 'inline', bases: 'ACGTACGTACGT', length: 12, topology: 'linear' },
        artifact: { schema: 'dnaforge.primer', relativePath: 'primers/registered.primer.json' },
      },
    });
    testDb
      .prepare(
        `INSERT INTO catalog_entities
      (id,type,name,locator,storage_type,status,workspace_id,created_at,updated_at)
      VALUES(?,'primer','Registered primer',?,'file','active',1,1,1)`
      )
      .run(id, `file://${path}`);
    bindCatalogEntityFileInDb(testDb, {
      entityId: id,
      path,
      workspaceRoot: ws,
      fileKind: 'primer-artifact',
    });

    if (enroll)
      testDb
        .prepare(
          `INSERT INTO org_registry_local_records
      (org_id,account_id,entity_id,client_id,workspace_id,workspace_uuid,home_workspace_id,
      kind,local_schema_revision_id,authority_kind,schema_id,schema_revision_id,
      claim_mutation_id,claim_source_revision,claim_local_event_seq,created_at,updated_at)
      VALUES(?,?,?,?,1,?,?,'oligo',?,'primer_artifact',?,?,?,?,?,1,1)`
        )
        .run(
          randomUUID(),
          randomUUID(),
          id,
          randomUUID(),
          randomUUID(),
          randomUUID(),
          entity.schemaRevisionId,
          randomUUID(),
          randomUUID(),
          randomUUID(),
          'a'.repeat(64),
          entity.eventSeq
        );
    materializeSpy.mockClear();
    return { id, path, bytes };
  }

  const retainedPrimerState = () =>
    JSON.stringify({
      audit: testDb.prepare('SELECT * FROM lims_audit ORDER BY event_seq').all(),
      entities: testDb.prepare('SELECT * FROM lims_entity ORDER BY id').all(),
      files: testDb.prepare('SELECT * FROM catalog_entity_files ORDER BY id').all(),
      enrolled: testDb.prepare('SELECT * FROM org_registry_local_records ORDER BY entity_id').all(),
      pending: testDb.prepare('SELECT * FROM native_catalog_publication_outbox').all(),
    });

  it('refuses moving a folder containing a registered primer before files or journals change', async () => {
    const primer = await savedPrimer();
    const before = retainedPrimerState();
    await expect(
      relocateEntityFile({
        workspaceRoot: ws,
        oldPath: join(ws, 'primers'),
        newPath: join(ws, 'renamed'),
      })
    ).rejects.toThrow(/registered with an organization/);
    expect(readFileSync(primer.path, 'utf8')).toBe(primer.bytes);
    expect(existsSync(join(ws, 'renamed'))).toBe(false);
    expect(retainedPrimerState()).toBe(before);
    expect(materializeSpy).not.toHaveBeenCalled();
    expect(existsSync(join(ws, '.dnaforge/migration/native-workspace-manifest-move.v1.json'))).toBe(
      false
    );
  });

  it('refuses a target move that would rewrite a registered primer legacy reference', async () => {
    const primer = await savedPrimer({ indirect: true });
    const before = retainedPrimerState();
    await expect(relocateEntityFile({ workspaceRoot: ws, oldPath, newPath })).rejects.toThrow(
      /registered with an organization/
    );
    expect(readFileSync(primer.path, 'utf8')).toBe(primer.bytes);
    expect(readFileSync(oldPath, 'utf8')).toBe('LOCUS old\n//\n');
    expect(existsSync(newPath)).toBe(false);
    expect(retainedPrimerState()).toBe(before);
    expect(materializeSpy).not.toHaveBeenCalled();
  });

  it('refuses relinking a missing registered primer without reversing the external move', async () => {
    const primer = await savedPrimer();
    const moved = join(ws, 'external.primer.json');
    renameSync(primer.path, moved);
    testDb
      .prepare("UPDATE catalog_entity_files SET status='missing' WHERE entity_id=?")
      .run(primer.id);
    const before = retainedPrimerState();
    await expect(
      relinkMovedEntityFile({ workspaceRoot: ws, oldPath: primer.path, newPath: moved })
    ).rejects.toThrow(/registered with an organization/);
    expect(existsSync(primer.path)).toBe(false);
    expect(readFileSync(moved, 'utf8')).toBe(primer.bytes);
    expect(retainedPrimerState()).toBe(before);
  });

  it.skipIf(process.platform === 'win32')(
    'refuses moving a registered primer through a directory alias',
    async () => {
      const primer = await savedPrimer();
      const alias = join(ws, 'alias');
      symlinkSync(join(ws, 'primers'), alias, 'dir');
      const before = retainedPrimerState();
      await expect(
        relocateEntityFile({
          workspaceRoot: ws,
          oldPath: join(alias, 'registered.primer.json'),
          newPath: join(ws, 'aliased-move.primer.json'),
        })
      ).rejects.toThrow(/registered with an organization/);
      expect(readFileSync(primer.path, 'utf8')).toBe(primer.bytes);
      expect(existsSync(join(ws, 'aliased-move.primer.json'))).toBe(false);
      expect(retainedPrimerState()).toBe(before);
    }
  );

  it('(a) happy path: moves the file and rebases catalog + indexed + LIMS in one op', async () => {
    const p = registerLimsEntityInDb(testDb, {
      workspaceId: 1,
      kind: 'plasmid',
      name: 'x',
      fields: { sequence: fileSeq(oldPath) },
    });
    seedCatalogFile(testDb, oldPath);
    const fileId = seedIndexed(testDb, oldPath);

    materializeSpy.mockClear();
    const result = await relocateEntityFile({ workspaceRoot: ws, oldPath, newPath });

    expect(result.newPath).toBe(newPath);
    expect(result.counts.lims.rebasedEntityIds).toEqual([p.id]);
    expect(existsSync(newPath)).toBe(true);
    expect(existsSync(oldPath)).toBe(false);
    expect(catalogPath(testDb, oldPath)).toBe(newPath);
    expect(limsRelPath(testDb, p.id)).toBe(newPath);
    expect(
      (testDb.prepare(`SELECT path FROM indexed_files WHERE id=?`).get(fileId) as { path: string })
        .path
    ).toBe(newPath);
    expect(materializeSpy).toHaveBeenCalledTimes(1);
  });

  it('updates a v2 direct-file placement in the same relocation operation', async () => {
    seedCatalogFile(testDb, oldPath, 'sequence-portable');
    writeNativeManifest(ws, 'old.gb');

    await relocateEntityFile({ workspaceRoot: ws, oldPath, newPath });

    const manifest = JSON.parse(readFileSync(join(ws, NATIVE_WORKSPACE_MANIFEST_PATH), 'utf8')) as {
      entities: Array<{ id: string; placement: { relativePath: string } }>;
    };
    expect(manifest.entities).toEqual([
      expect.objectContaining({
        id: 'sequence-portable',
        placement: expect.objectContaining({ relativePath: 'moved.gb' }),
      }),
    ]);
    expect(catalogMetadata(testDb, oldPath)).toMatchObject({
      portableId: 'sequence-portable',
      placement: { kind: 'file', relativePath: 'moved.gb' },
    });
    expect(existsSync(join(ws, '.dnaforge/migration/native-workspace-manifest-move.v1.json'))).toBe(
      false
    );
  });

  it.each(['internal', 'external'] as const)(
    '%s committed move retains file and manifest when derived export fails',
    async (mode) => {
      const entity = registerLimsEntityInDb(testDb, {
        workspaceId: 1,
        kind: 'plasmid',
        name: 'settled move',
        fields: { sequence: fileSeq(oldPath) },
      });
      seedCatalogFile(testDb, oldPath, 'sequence-portable');
      writeNativeManifest(ws, 'old.gb');
      const bytes = readFileSync(oldPath);
      if (mode === 'external') renameSync(oldPath, newPath);
      materializeSpy.mockImplementationOnce(() => {
        throw new Error('injected derived export failure');
      });

      const result = await (mode === 'internal' ? relocateEntityFile : relinkMovedEntityFile)({
        workspaceRoot: ws,
        oldPath,
        newPath,
      }).catch(() => null);

      expect(existsSync(newPath)).toBe(true);
      expect(existsSync(oldPath)).toBe(false);
      expect(readFileSync(newPath)).toEqual(bytes);
      expect(catalogPath(testDb, oldPath)).toBe(newPath);
      expect(limsRelPath(testDb, entity.id)).toBe(newPath);
      const manifest = JSON.parse(
        readFileSync(join(ws, NATIVE_WORKSPACE_MANIFEST_PATH), 'utf8')
      ) as { entities: Array<{ placement: { relativePath: string } }> };
      expect(manifest.entities[0]?.placement.relativePath).toBe('moved.gb');
      expect(result).toMatchObject({ newPath });
      expect(result?.delivery).toMatchObject({ status: 'pending', reason: 'export_pending' });
      if (result?.delivery?.status !== 'pending') throw new Error('Delivery receipt missing');
      materializeSpy.mockClear();
      await expect(
        retryRelocationDelivery({ receiptId: result.delivery.receiptId })
      ).resolves.toMatchObject({
        newPath,
        nativeActionId: result.nativeActionId,
        delivery: { status: 'complete' },
      });
      expect(materializeSpy).toHaveBeenCalledTimes(1);
      expect(readFileSync(newPath)).toEqual(bytes);
      expect(catalogPath(testDb, oldPath)).toBe(newPath);
      expect(limsRelPath(testDb, entity.id)).toBe(newPath);
      await expect(
        retryRelocationDelivery({ receiptId: result.delivery.receiptId })
      ).rejects.toThrow('RELOCATE_DELIVERY_UNAVAILABLE');
    }
  );

  it('retains committed native placement and an owned retry when journal cleanup fails', async () => {
    seedCatalogFile(testDb, oldPath, 'sequence-portable');
    writeNativeManifest(ws, 'old.gb');
    hoisted.cleanupFails = true;
    const result = await relocateEntityFile({ workspaceRoot: ws, oldPath, newPath });
    expect(result.delivery).toMatchObject({ status: 'pending', reason: 'journal_pending' });
    expect(existsSync(oldPath)).toBe(false);
    expect(existsSync(newPath)).toBe(true);
    expect(catalogPath(testDb, oldPath)).toBe(newPath);
    if (result.delivery?.status !== 'pending') throw new Error('Delivery receipt missing');
    await expect(
      retryRelocationDelivery({ receiptId: result.delivery.receiptId }, 999)
    ).rejects.toThrow('RELOCATE_DELIVERY_UNAVAILABLE');
    hoisted.cleanupFails = false;
    await expect(
      retryRelocationDelivery({ receiptId: result.delivery.receiptId })
    ).resolves.toMatchObject({ delivery: { status: 'complete' } });
    expect(existsSync(join(ws, '.dnaforge/migration/native-workspace-manifest-move.v1.json'))).toBe(
      false
    );
  });

  it('restores the portable manifest after its write acknowledgement fails', async () => {
    seedCatalogFile(testDb, oldPath, 'sequence-portable');
    writeNativeManifest(ws, 'old.gb');
    hoisted.manifestAckFails = true;
    await expect(relocateEntityFile({ workspaceRoot: ws, oldPath, newPath })).rejects.toThrow(
      'injected manifest acknowledgement failure'
    );
    expect(existsSync(oldPath)).toBe(true);
    expect(existsSync(newPath)).toBe(false);
    expect(catalogPath(testDb, oldPath)).toBe(oldPath);
    const manifest = JSON.parse(readFileSync(join(ws, NATIVE_WORKSPACE_MANIFEST_PATH), 'utf8')) as {
      entities: Array<{ placement: { relativePath: string } }>;
    };
    expect(manifest.entities[0]?.placement.relativePath).toBe('old.gb');
  });

  it('settles a committed delivery journal after cold owner reload before another move', async () => {
    seedCatalogFile(testDb, oldPath, 'sequence-portable');
    writeNativeManifest(ws, 'old.gb');
    const secondOld = join(ws, 'second.gb');
    const secondNew = join(ws, 'second-moved.gb');
    writeFileSync(secondOld, 'LOCUS second\n//\n');
    seedCatalogFile(testDb, secondOld, 'second-portable');
    const manifestPath = join(ws, NATIVE_WORKSPACE_MANIFEST_PATH);
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.entities.push({
      id: 'second-portable',
      type: 'sequence',
      name: 'Second',
      placement: { kind: 'file', relativePath: 'second.gb', fileKind: 'genbank' },
    });
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
    hoisted.cleanupFails = true;
    const first = await relocateEntityFile({ workspaceRoot: ws, oldPath, newPath });
    expect(first.delivery).toMatchObject({ status: 'pending' });
    hoisted.cleanupFails = false;
    const cold = createWorkspaceRelocationTestOwner(testDb, ws);
    await expect(
      cold.relocateEntityFile({ workspaceRoot: ws, oldPath: secondOld, newPath: secondNew })
    ).resolves.toMatchObject({ newPath: secondNew, delivery: { status: 'complete' } });
    expect(existsSync(newPath)).toBe(true);
    expect(existsSync(oldPath)).toBe(false);
    expect(catalogPath(testDb, oldPath)).toBe(newPath);
    expect(catalogPath(testDb, secondOld)).toBe(secondNew);
    expect(existsSync(join(ws, '.dnaforge/migration/native-workspace-manifest-move.v1.json'))).toBe(
      false
    );
  });

  it('refuses delivery into a different logical workspace at the same physical root', async () => {
    seedCatalogFile(testDb, oldPath, 'sequence-portable');
    writeNativeManifest(ws, 'old.gb');
    materializeSpy.mockImplementationOnce(() => {
      throw new Error('injected export failure');
    });
    const result = await relocateEntityFile({ workspaceRoot: ws, oldPath, newPath });
    if (result.delivery?.status !== 'pending') throw new Error('Delivery receipt missing');
    testDb.prepare('UPDATE workspaces SET path=? WHERE id=1').run(join(ws, 'old-registration'));
    testDb
      .prepare("INSERT INTO workspaces (id,name,path,created_at) VALUES (2,'Replacement',?,0)")
      .run(ws);
    materializeSpy.mockClear();
    await expect(retryRelocationDelivery({ receiptId: result.delivery.receiptId })).rejects.toThrow(
      'RELOCATE_DELIVERY_BINDING_CHANGED'
    );
    expect(materializeSpy).not.toHaveBeenCalled();
    expect(existsSync(newPath)).toBe(true);
    expect(catalogPath(testDb, oldPath)).toBe(newPath);
  });

  it('retries accepted scientific move delivery without another acceptance or identity change', async () => {
    ws = realpathSync(ws);
    testDb.prepare('UPDATE workspaces SET path=?, repo_uuid=? WHERE id=1').run(ws, randomUUID());
    unlinkSync(join(ws, 'old.gb'));
    const dbPath = join(realpathSync(mkdtempSync(join(tmpdir(), 'reloc-db-'))), 'state.sqlite');
    await testDb.backup(dbPath);
    testDb.close();
    testDb = openFileTestDb(dbPath);
    testDb.pragma('foreign_keys = ON');
    const sourcePath = 'accepted-sequence.json';
    const destinationPath = 'delivery-blocker/moved.json';
    const resourceId = 'accepted-move-sequence';
    const parsed = parseResourceId(resourceId);
    if (!parsed.ok) throw new Error('Invalid synthetic resource ID');
    await submitScientificWorkspace({
      db: testDb,
      workspaceId: 1,
      request: {
        operationId: 'seed-accepted-move',
        expectedHead: null,
        source: {
          kind: 'documents',
          entries: [
            {
              resourceId,
              path: sourcePath,
              document: {
                formatVersion: 1,
                kind: 'sequence',
                name: 'Synthetic accepted move',
                molecule: 'DNA',
                bases: 'ACGTACGT',
                topology: 'linear',
                annotations: [],
                fields: {},
              },
            },
          ],
        },
      },
    });
    const store = new ScientificObjectStore(testDb, 1);
    const before = store.read();
    const original = before.reader.current(parsed.value);
    const bytes = readFileSync(join(ws, sourcePath));
    const blocker = join(ws, 'delivery-blocker');
    const deliver = scientificDelivery.materializeScientificWorkspace;
    let calls = 0;
    let blocked = false;
    const interrupted = vi
      .spyOn(scientificDelivery, 'materializeScientificWorkspace')
      .mockImplementation(async (...args) => {
        if (++calls === 2) {
          writeFileSync(blocker, 'owned synthetic delivery blocker');
          blocked = true;
        }
        return deliver(...args);
      });
    try {
      const first = await relocateEntityFile({
        workspaceRoot: ws,
        oldPath: join(ws, sourcePath),
        newPath: join(ws, destinationPath),
      });
      expect(first.delivery).toMatchObject({ status: 'pending', reason: 'scientific_pending' });
      if (first.delivery?.status !== 'pending') throw new Error('Delivery receipt missing');
      expect(first.nativeActionId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u
      );
      const accepted = store.read();
      expect(accepted.head).not.toBe(before.head);
      expect(accepted.reader.current(parsed.value)).toEqual(original);
      expect(store.catalog().entries.find((slot) => slot.resourceId === resourceId)?.path).toBe(
        destinationPath
      );
      unlinkSync(blocker);
      blocked = false;
      await expect(
        retryRelocationDelivery({ receiptId: first.delivery.receiptId })
      ).resolves.toMatchObject({
        nativeActionId: first.nativeActionId,
        delivery: { status: 'complete' },
      });
      expect(store.read().head).toBe(accepted.head);
      expect(store.read().reader.current(parsed.value)).toEqual(original);
      expect(readFileSync(join(ws, destinationPath))).toEqual(bytes);
      expect(existsSync(join(ws, sourcePath))).toBe(false);
    } finally {
      interrupted.mockRestore();
      if (blocked) unlinkSync(blocker);
    }
  });

  it('restores the v2 manifest and file when the catalog transaction fails', async () => {
    seedCatalogFile(testDb, oldPath, 'sequence-portable');
    writeNativeManifest(ws, 'old.gb');
    hoisted.forceThrow = new Error('injected catalog failure');

    await expect(relocateEntityFile({ workspaceRoot: ws, oldPath, newPath })).rejects.toThrow(
      'injected catalog failure'
    );

    expect(existsSync(oldPath)).toBe(true);
    expect(existsSync(newPath)).toBe(false);
    const manifest = JSON.parse(readFileSync(join(ws, NATIVE_WORKSPACE_MANIFEST_PATH), 'utf8')) as {
      entities: Array<{ placement: { relativePath: string } }>;
    };
    expect(manifest.entities[0]?.placement.relativePath).toBe('old.gb');
    expect(existsSync(join(ws, '.dnaforge/migration/native-workspace-manifest-move.v1.json'))).toBe(
      false
    );
  });

  it.each(['current', 'missing'])(
    'updates the same v2 placement when reconcile proves an external move from a %s binding',
    async (status) => {
      seedCatalogFile(testDb, oldPath, 'sequence-portable');
      writeNativeManifest(ws, 'old.gb');
      renameSync(oldPath, newPath);
      testDb.prepare('UPDATE catalog_entity_files SET status=? WHERE path=?').run(status, oldPath);

      await relinkMovedEntityFile({ workspaceRoot: ws, oldPath, newPath });

      const manifest = JSON.parse(
        readFileSync(join(ws, NATIVE_WORKSPACE_MANIFEST_PATH), 'utf8')
      ) as {
        entities: Array<{ placement: { relativePath: string } }>;
      };
      expect(manifest.entities[0]?.placement.relativePath).toBe('moved.gb');
      expect(catalogPath(testDb, oldPath)).toBe(newPath);
    }
  );

  it.each(['internal', 'external'] as const)(
    '%s move borrows the renderer mutation capability while a replica writer is queued',
    async (mode) => {
      const ownerId = 91;
      const releaseOuter = await acquireWorkspaceMutationShared(ws);
      const token = workspaceMutationCapabilities.issue(
        ownerId,
        workspaceMutationRootIdentity(ws),
        releaseOuter
      );
      let pullEntered = false;
      const pendingPull = acquireWorkspaceSyncMutationLease(ws).then((release) => {
        pullEntered = true;
        return release;
      });
      await Promise.resolve();
      expect(pullEntered).toBe(false);

      if (mode === 'external') renameSync(oldPath, newPath);
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        await expect(
          Promise.race([
            (mode === 'internal' ? relocateEntityFile : relinkMovedEntityFile)(
              { workspaceRoot: ws, oldPath, newPath, mutationToken: token },
              ownerId
            ),
            new Promise((_, reject) => {
              timeout = setTimeout(() => reject(new Error('Nested mutation lease stalled')), 1000);
            }),
          ])
        ).resolves.toMatchObject({ newPath });
        expect(pullEntered).toBe(false);
      } finally {
        clearTimeout(timeout);
        workspaceMutationCapabilities.release(token, ownerId);
        const release = await pendingPull;
        release();
      }

      const releasePull = await pendingPull;
      expect(pullEntered).toBe(true);
      releasePull();
    }
  );

  it.each([
    ['internal', 'internal'],
    ['internal', 'external'],
    ['external', 'internal'],
    ['external', 'external'],
  ] as const)(
    '%s capability move completes while an unrelated %s move waits for its lease',
    async (nestedMode, waitingMode) => {
      const ownerId = 92;
      const otherOld = join(ws, 'other.gb');
      const otherNew = join(ws, 'other-moved.gb');
      writeFileSync(otherOld, 'other sequence');
      if (waitingMode === 'external') renameSync(otherOld, otherNew);
      if (nestedMode === 'external') renameSync(oldPath, newPath);
      const releaseOuter = await acquireWorkspaceMutationShared(ws);
      const token = workspaceMutationCapabilities.issue(
        ownerId,
        workspaceMutationRootIdentity(ws),
        releaseOuter
      );
      let writerEntered = false;
      const pendingWriter = acquireWorkspaceSyncMutationLease(ws).then((release) => {
        writerEntered = true;
        return release;
      });
      let requested!: () => void;
      const leaseRequested = new Promise<void>((resolve) => {
        requested = resolve;
      });
      const original = mutationLease.withDeclaredWorkspaceMutation;
      const spy = vi
        .spyOn(mutationLease, 'withDeclaredWorkspaceMutation')
        .mockImplementation((...args) => {
          requested();
          return original(...args);
        });
      const waiting = (waitingMode === 'internal' ? relocateEntityFile : relinkMovedEntityFile)({
        workspaceRoot: ws,
        oldPath: otherOld,
        newPath: otherNew,
      });
      await leaseRequested;
      spy.mockRestore();
      const nested = (nestedMode === 'internal' ? relocateEntityFile : relinkMovedEntityFile)(
        { workspaceRoot: ws, oldPath, newPath, mutationToken: token },
        ownerId
      );
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        await expect(
          Promise.race([
            nested,
            new Promise((_, reject) => {
              timeout = setTimeout(() => reject(new Error('Move lock order stalled')), 1000);
            }),
          ])
        ).resolves.toMatchObject({ newPath });
        expect(writerEntered).toBe(false);
      } finally {
        clearTimeout(timeout);
        workspaceMutationCapabilities.release(token, ownerId);
        releaseOuter();
        (await pendingWriter)();
        await Promise.allSettled([waiting, nested]);
      }
      await expect(waiting).resolves.toMatchObject({ newPath: otherNew });
      expect(existsSync(newPath)).toBe(true);
      expect(existsSync(otherNew)).toBe(true);
    }
  );

  it('(b) preflight rejects an OCCUPIED destination BEFORE moving — the file never leaves oldPath', async () => {
    registerLimsEntityInDb(testDb, {
      workspaceId: 1,
      kind: 'plasmid',
      name: 'x',
      fields: { sequence: fileSeq(oldPath) },
    });
    writeFileSync(newPath, 'something already here');

    await expect(relocateEntityFile({ workspaceRoot: ws, oldPath, newPath })).rejects.toThrow(
      /MOVE_EXISTS/
    );
    expect(existsSync(oldPath)).toBe(true);
  });

  it('preserves a destination claimed after preflight and retries with the same catalog identity', async () => {
    seedCatalogFile(testDb, oldPath);
    const original = readFileSync(oldPath);
    const occupant = Buffer.from('another writer');
    hoisted.afterMovePreparation.mockImplementationOnce(() =>
      writeFileSync(newPath, occupant, { flag: 'wx' })
    );
    await expect(relocateEntityFile({ workspaceRoot: ws, oldPath, newPath })).rejects.toThrow(
      'MOVE_EXISTS'
    );
    expect(readFileSync(newPath)).toEqual(occupant);
    expect(readFileSync(oldPath)).toEqual(original);
    expect(catalogPath(testDb, oldPath)).toBe(oldPath);
    const parked = join(ws, 'other-writer.gb');
    renameSync(newPath, parked);
    await expect(
      relocateEntityFile({ workspaceRoot: ws, oldPath, newPath })
    ).resolves.toMatchObject({ newPath });
    expect(readFileSync(parked)).toEqual(occupant);
    expect(readFileSync(newPath)).toEqual(original);
    expect(existsSync(oldPath)).toBe(false);
    expect(catalogPath(testDb, oldPath)).toBe(newPath);
  });
  it('settles only the unexecuted primer move when its destination is claimed and can retry it', async () => {
    const primer = await savedPrimer({ enroll: false });
    const relativePath = 'primers/renamed.primer.json';
    const destination = join(ws, relativePath);
    const pending = () =>
      testDb
        .prepare(
          "SELECT p.operation_id FROM native_catalog_publication_outbox p JOIN catalog_entity_events e ON e.id=p.operation_id WHERE e.entity_id=? AND e.event_type='primer_file_move_prepared'"
        )
        .all(primer.id);
    hoisted.afterMovePreparation.mockImplementationOnce(() => {
      expect(pending()).toHaveLength(1);
      writeFileSync(destination, 'intervening file', { flag: 'wx' });
    });
    const input = { workspaceRoot: ws, oldPath: primer.path, newPath: destination };
    await expect(relocateEntityFile(input)).rejects.toThrow('MOVE_EXISTS');
    expect(pending()).toEqual([]);
    expect(readFileSync(destination, 'utf8')).toBe('intervening file');
    expect(readFileSync(primer.path, 'utf8')).toBe(primer.bytes);
    renameSync(destination, join(ws, 'intervening-file'));
    await expect(relocateEntityFile(input)).resolves.toMatchObject({ newPath: destination });
    expect(pending()).toEqual([]);
    expect(
      readBoundPrimerArtifact(readFileSync(destination, 'utf8'), relativePath, primer.id).id
    ).toBe(primer.id);
    expect(
      testDb
        .prepare("SELECT path FROM catalog_entity_files WHERE entity_id=? AND status='current'")
        .all(primer.id)
    ).toEqual([{ path: destination }]);
  });
  it('(c) preflight rejects a uniqueness-violating move BEFORE moving (another active owner at newPath)', async () => {
    registerLimsEntityInDb(testDb, {
      workspaceId: 1,
      kind: 'plasmid',
      name: 'a',
      fields: { sequence: fileSeq(oldPath) },
    });

    registerLimsEntityInDb(testDb, {
      workspaceId: 1,
      kind: 'plasmid',
      name: 'b',
      fields: { sequence: fileSeq(newPath) },
    });

    await expect(relocateEntityFile({ workspaceRoot: ws, oldPath, newPath })).rejects.toThrow(
      /already owned/i
    );
    expect(existsSync(oldPath)).toBe(true);
    expect(existsSync(newPath)).toBe(false);
  });

  it('(d) preflight rejects a catalog-conflicting move BEFORE moving (stale catalog row at newPath)', async () => {
    registerLimsEntityInDb(testDb, {
      workspaceId: 1,
      kind: 'plasmid',
      name: 'a',
      fields: { sequence: fileSeq(oldPath) },
    });
    seedCatalogFile(testDb, oldPath);
    seedCatalogFile(testDb, newPath);

    await expect(relocateEntityFile({ workspaceRoot: ws, oldPath, newPath })).rejects.toThrow(
      /RELOCATE_CATALOG_CONFLICT/
    );
    expect(existsSync(oldPath)).toBe(true);
  });

  it('(e) a post-move failure COMPENSATES: file moved back to oldPath, DB unchanged', async () => {
    const p = registerLimsEntityInDb(testDb, {
      workspaceId: 1,
      kind: 'plasmid',
      name: 'x',
      fields: { sequence: fileSeq(oldPath) },
    });
    seedCatalogFile(testDb, oldPath);
    materializeSpy.mockClear();
    hoisted.forceThrow = new Error('boom in the atomic txn');

    await expect(relocateEntityFile({ workspaceRoot: ws, oldPath, newPath })).rejects.toThrow(
      /boom in the atomic txn/
    );

    expect(existsSync(oldPath)).toBe(true);
    expect(existsSync(newPath)).toBe(false);
    expect(catalogPath(testDb, oldPath)).toBe(oldPath);
    expect(limsRelPath(testDb, p.id)).toBe(oldPath);
    expect(materializeSpy).not.toHaveBeenCalled();
  });

  it('(f) oldPath === newPath is a no-op (zero counts, no fs churn)', async () => {
    registerLimsEntityInDb(testDb, {
      workspaceId: 1,
      kind: 'plasmid',
      name: 'x',
      fields: { sequence: fileSeq(oldPath) },
    });
    const result = await relocateEntityFile({ workspaceRoot: ws, oldPath, newPath: oldPath });
    expect(result.counts.lims.rebasedEntityIds).toEqual([]);
    expect(existsSync(oldPath)).toBe(true);
  });

  it('(g) a cross-workspace move (newPath outside workspaceRoot) is REJECTED before the file moves', async () => {
    registerLimsEntityInDb(testDb, {
      workspaceId: 1,
      kind: 'plasmid',
      name: 'x',
      fields: { sequence: fileSeq(oldPath) },
    });
    const otherWs = mkdtempSync(join(tmpdir(), 'reloc-ipc-other-'));
    await expect(
      relocateEntityFile({ workspaceRoot: ws, oldPath, newPath: join(otherWs, 'moved.gb') })
    ).rejects.toThrow(/RELOCATE_CROSS_WORKSPACE/);
    expect(existsSync(oldPath)).toBe(true);
  });

  it('(h) concurrent moves to the SAME destination SERIALIZE — one wins, one gets MOVE_EXISTS, no overwrite', async () => {
    const aOld = join(ws, 'a.gb');
    const bOld = join(ws, 'b.gb');
    const dest = join(ws, 'dest.gb');
    writeFileSync(aOld, 'AAA');
    writeFileSync(bOld, 'BBB');
    registerLimsEntityInDb(testDb, {
      workspaceId: 1,
      kind: 'plasmid',
      name: 'a',
      fields: { sequence: fileSeq(aOld) },
    });
    registerLimsEntityInDb(testDb, {
      workspaceId: 1,
      kind: 'plasmid',
      name: 'b',
      fields: { sequence: fileSeq(bOld) },
    });

    const results = await Promise.allSettled([
      relocateEntityFile({ workspaceRoot: ws, oldPath: aOld, newPath: dest }),
      relocateEntityFile({ workspaceRoot: ws, oldPath: bOld, newPath: dest }),
    ]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(String(rejected[0].reason)).toMatch(/MOVE_EXISTS/);
    expect(existsSync(dest)).toBe(true);

    expect(existsSync(aOld) !== existsSync(bOld)).toBe(true);
  });

  it('(i) an unwritable affected .primer.json ABORTS the move (fail-closed) — file back at oldPath, DB unchanged', async () => {
    const p = registerLimsEntityInDb(testDb, {
      workspaceId: 1,
      kind: 'plasmid',
      name: 'x',
      fields: { sequence: fileSeq(oldPath) },
    });
    seedCatalogFile(testDb, oldPath);

    const primer = join(ws, 'p.primer.json');
    writeFileSync(
      primer,
      JSON.stringify({
        schema: 'dnaforge.primer',
        file: { workspaceRelativePath: 'p.primer.json' },
        bindings: [
          { id: 'b0', relation: 'binds_to_sequence', target: { workspaceRelativePath: 'old.gb' } },
        ],
      })
    );

    mkdirSync(`${primer}.reloc.tmp`, { recursive: true });
    materializeSpy.mockClear();

    await expect(relocateEntityFile({ workspaceRoot: ws, oldPath, newPath })).rejects.toThrow(
      /RELOCATE_PRIMER_WRITE_FAILED/
    );

    expect(existsSync(oldPath)).toBe(true);
    expect(existsSync(newPath)).toBe(false);
    expect(catalogPath(testDb, oldPath)).toBe(oldPath);
    expect(limsRelPath(testDb, p.id)).toBe(oldPath);
    expect(materializeSpy).not.toHaveBeenCalled();
  });
});
