// @vitest-environment node
import { mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { serializeGenBank } from '@waypoint/sequence-utils';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildNotebookPackageMetadata,
  serializeNotebookPackageMetadata,
} from '../db/notebook-package';
import { serializeNotebookMarkdown } from '../db/notebook-markdown-codec';
import {
  buildSequencePackageDocument,
  serializeSequencePackageDocument,
} from '../db/sequence-package';
import {
  MANAGED_SEQUENCE_CONTENT_FIELD,
  MANAGED_SEQUENCE_DOCUMENT_FIELD,
} from '../shared/managed-sequence-document';
import {
  ENTITY_ARTIFACT_CURRENT_SCHEMA,
  ENTITY_ARTIFACT_SCHEMA,
  entityArtifactSchemaSnapshot,
  parseEntityArtifact,
} from '../shared/entity-artifact';
import { createTestDb } from './__tests__/test-db';
import { ensureSchema } from './schema';
import { seedLimsBuiltinsInDb } from './lims-engine-core';
import { readLimsAuditExportRowsFromWorkspace } from './lims-git-export';
import {
  archiveLimsEntityInDb,
  getLimsRegistryPreviewInDb,
  listLimsEntitySchemasInDb,
  queryLimsEntitiesInDb,
  refineLimsSchemaInDb,
  registerLimsEntityInDb,
} from './lims';
import { reconcileWorkspaceEntitiesInMain } from './workspace-entity-reconciliation';
import { relocateWorkspaceFileRefsInDb } from './workspace-relocate';

let db: Database.Database;
let workspaceRoot: string;

beforeEach(() => {
  workspaceRoot = mkdtempSync(join(tmpdir(), 'dnaforge-entity-reconcile-'));
  db = createTestDb();
  ensureSchema(db, ':memory:');
  seedLimsBuiltinsInDb(db);
  db.prepare(
    'INSERT INTO workspaces (id, name, path, repo_uuid, created_at) VALUES (1, ?, ?, ?, 1)'
  ).run('Test Workspace', workspaceRoot, 'ws-reconcile-uuid');
});

afterEach(() => {
  db.close();
  rmSync(workspaceRoot, { recursive: true, force: true });
});

function writeNotebookPackage(name: string, id: string, title: string, body: string): string {
  const pkgRoot = join(workspaceRoot, name);
  mkdirSync(join(pkgRoot, '.forge'), { recursive: true });
  const metaPath = join(pkgRoot, '.forge', 'notebook.json');
  writeFileSync(
    metaPath,
    serializeNotebookPackageMetadata(
      buildNotebookPackageMetadata({
        id,
        title,
        markdownFileName: `${name}.md`,
        updatedAt: '2026-09-01T00:00:00.000Z',
      })
    )
  );
  const serialized = serializeNotebookMarkdown({
    identity: { id, title, formatVersion: 2 },
    content: {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: body }] }],
    },
  });
  writeFileSync(join(pkgRoot, `${name}.md`), serialized.markdown);
  for (const payload of serialized.payloads) {
    const payloadPath = join(pkgRoot, payload.relativePath);
    mkdirSync(dirname(payloadPath), { recursive: true });
    writeFileSync(payloadPath, payload.content);
  }
  return metaPath;
}

describe('reconcileWorkspaceEntitiesInMain', () => {
  it('refreshes a saved sequence and its SQLite audit without rewriting the workspace Registry export', async () => {
    const id = 'saved-sequence';
    const packageRoot = join(workspaceRoot, 'Sequence');
    const marker = join(packageRoot, '.forge', 'plasmid.json');
    mkdirSync(dirname(marker), { recursive: true });
    const writeSavedSequence = (sequence: string) => {
      writeFileSync(
        join(packageRoot, 'sequence.gb'),
        serializeGenBank({
          id,
          name: 'Sequence',
          description: '',
          sequence,
          length: sequence.length,
          annotations: [],
          circular: false,
        })
      );
      writeFileSync(
        marker,
        serializeSequencePackageDocument(
          buildSequencePackageDocument({ id, name: 'Sequence', product: { file: 'sequence.gb' } })
        )
      );
    };
    const request = { workspaceRoot, candidatePaths: [marker] };
    writeSavedSequence('ACGT');
    expect(await reconcileWorkspaceEntitiesInMain(db, request)).toMatchObject({
      reconciled: 1,
      conflicts: 0,
      errors: [],
    });
    const manifest = join(workspaceRoot, '.waypoint', 'lims', 'manifest.json');
    const beforeManifest = readFileSync(manifest, 'utf8');
    const beforeExport = readLimsAuditExportRowsFromWorkspace(workspaceRoot);
    expect(beforeExport.at(-1)).toMatchObject({ subject_id: id, event_type: 'entity_registered' });

    writeSavedSequence('ACGTAC');
    expect(await reconcileWorkspaceEntitiesInMain(db, request)).toMatchObject({
      reconciled: 1,
      conflicts: 0,
      errors: [],
    });
    const [sequence] = queryLimsEntitiesInDb(db, { id, limit: 1 });
    expect(sequence.fields[MANAGED_SEQUENCE_CONTENT_FIELD]).toMatchObject({ length: 6 });
    expect(
      db.prepare('SELECT event_type FROM lims_audit WHERE event_seq=?').get(sequence.eventSeq)
    ).toEqual({ event_type: 'entity_updated' });
    expect(readFileSync(manifest, 'utf8')).toBe(beforeManifest);
    expect(readLimsAuditExportRowsFromWorkspace(workspaceRoot)).toEqual(beforeExport);
  });

  it('preserves the settled audit and managed sequence binding when refreshing a moved package', async () => {
    const id = 'moved-sequence';
    const packageRoot = join(workspaceRoot, 'Sequence');
    const destinationRoot = join(workspaceRoot, 'Moved-sequence');
    const marker = join(packageRoot, '.forge', 'plasmid.json');
    const productPath = join(packageRoot, 'sequence.gb');
    mkdirSync(dirname(marker), { recursive: true });
    const product = serializeGenBank({
      id,
      name: 'Sequence',
      description: '',
      sequence: 'ACGT',
      length: 4,
      annotations: [],
      circular: false,
    });
    const metadata = serializeSequencePackageDocument(
      buildSequencePackageDocument({ id, name: 'Sequence', product: { file: 'sequence.gb' } })
    );
    writeFileSync(productPath, product);
    writeFileSync(marker, metadata);
    expect(
      await reconcileWorkspaceEntitiesInMain(db, { workspaceRoot, candidatePaths: [marker] })
    ).toMatchObject({ reconciled: 1, conflicts: 0, errors: [] });
    const [initial] = queryLimsEntitiesInDb(db, { id, limit: 1 });
    expect(initial.fields[MANAGED_SEQUENCE_DOCUMENT_FIELD]).toEqual({
      kind: 'managed-sequence',
      packageId: id,
      packageRoot,
    });
    db.prepare(
      `INSERT INTO catalog_entities
       (id, type, name, locator, storage_type, status, created_at, updated_at)
       VALUES (?, 'file', 'sequence.gb', ?, 'file', 'active', 0, 0)`
    ).run('sequence-catalog', `file://${productPath}`);
    db.prepare(
      `INSERT INTO catalog_entity_files
       (id, entity_id, workspace_id, path, file_kind, status, created_at, updated_at)
       VALUES ('sequence-file', 'sequence-catalog', 1, ?, 'genbank', 'current', 0, 0)`
    ).run(productPath);
    renameSync(packageRoot, destinationRoot);
    const moved = db.transaction(() =>
      relocateWorkspaceFileRefsInDb(db, {
        workspaceRoot,
        oldPath: packageRoot,
        newPath: destinationRoot,
      })
    )();
    expect(moved.catalog.updated).toBe(1);
    expect(
      db.prepare('SELECT path FROM catalog_entity_files WHERE id=?').get('sequence-file')
    ).toEqual({ path: join(destinationRoot, 'sequence.gb') });
    const settledAudit = db.prepare('SELECT * FROM lims_audit ORDER BY event_seq').all();
    const [settled] = queryLimsEntitiesInDb(db, { id, limit: 1 });
    const refreshed = await reconcileWorkspaceEntitiesInMain(db, {
      workspaceRoot,
      candidatePaths: [join(destinationRoot, '.forge', 'plasmid.json')],
    });
    expect(refreshed).toMatchObject({ conflicts: 0, errors: [] });
    expect(db.prepare('SELECT * FROM lims_audit ORDER BY event_seq').all()).toEqual(settledAudit);
    expect(refreshed.reconciled).toBe(0);
    const [recovered] = queryLimsEntitiesInDb(db, { id, limit: 1 });
    const expectedDocument = {
      kind: 'managed-sequence',
      packageId: id,
      packageRoot: destinationRoot,
    };
    expect(settled.fields[MANAGED_SEQUENCE_DOCUMENT_FIELD]).toEqual(expectedDocument);
    expect(recovered.fields[MANAGED_SEQUENCE_DOCUMENT_FIELD]).toEqual(expectedDocument);
    expect(recovered).toMatchObject({ id: initial.id, workspaceId: initial.workspaceId });
    expect(recovered.fields[MANAGED_SEQUENCE_CONTENT_FIELD]).toEqual(
      initial.fields[MANAGED_SEQUENCE_CONTENT_FIELD]
    );
    expect(readFileSync(join(destinationRoot, '.forge', 'plasmid.json'), 'utf8')).toBe(metadata);
    expect(readFileSync(join(destinationRoot, 'sequence.gb'), 'utf8')).toBe(product);
  });

  it('atomically reconciles a notebook package into catalog, pages, projection receipts, and LIMS', async () => {
    writeNotebookPackage('Experiment', 'nb-1', 'Experiment', 'Initial notes');

    const first = await reconcileWorkspaceEntitiesInMain(db, { workspaceRoot });
    expect(first).toMatchObject({
      scanned: 1,
      reconciled: 1,
      conflicts: 0,
      errors: [],
    });
    expect(first.updatedNotebooks).toHaveLength(1);

    const pageId = first.updatedNotebooks![0];
    const page = db.prepare('SELECT id, title FROM pages WHERE id = ?').get(pageId) as {
      id: string;
      title: string;
    };
    expect(page).toEqual({ id: pageId, title: 'Experiment' });

    const receipt = db
      .prepare('SELECT synchronized_fingerprint FROM entity_projection_sources WHERE entity_id = ?')
      .get(pageId) as { synchronized_fingerprint: string } | undefined;
    expect(receipt?.synchronized_fingerprint).toBeTruthy();

    const limsEntities = queryLimsEntitiesInDb(db, { id: pageId, includeArchived: true, limit: 1 });
    expect(limsEntities).toHaveLength(1);
    expect(limsEntities[0].kind).toBe('notebook');

    const second = await reconcileWorkspaceEntitiesInMain(db, { workspaceRoot });
    expect(second).toMatchObject({
      scanned: 1,
      reconciled: 0,
      conflicts: 0,
      errors: [],
    });
  });

  it('leaves a remembered developer import source outside catalog, pages, and LIMS', async () => {
    writeNotebookPackage('Experiment', 'nb-source', 'Experiment', 'Fixture notes');
    db.prepare('INSERT INTO settings(key,value,updated_at) VALUES(?,?,?)').run(
      'developer-import-source-roots',
      JSON.stringify([workspaceRoot]),
      Date.now()
    );
    const counts = () =>
      db
        .prepare(
          `SELECT (SELECT COUNT(*) FROM catalog_entity_files) AS files,
            (SELECT COUNT(*) FROM pages) AS pages,
            (SELECT COUNT(*) FROM lims_entity WHERE kind='notebook') AS notebooks`
        )
        .get();
    const before = counts();

    await expect(reconcileWorkspaceEntitiesInMain(db, { workspaceRoot })).resolves.toEqual({
      scanned: 0,
      reconciled: 0,
      conflicts: 0,
      errors: [],
    });
    expect(counts()).toEqual(before);
  });

  it('keeps the scoped page and its package binding when reconciling an older notebook registration', async () => {
    const marker = writeNotebookPackage('Experiment', 'nb-1', 'Experiment', 'Original notes');
    const id = 'ws-reconcile-uuid::nb-1';
    const request = { workspaceRoot, candidatePaths: [marker] };
    const catalog = () =>
      db
        .prepare('SELECT id, locator, storage_type, metadata FROM catalog_entities WHERE id=?')
        .get(id);
    const page = () => db.prepare('SELECT * FROM pages WHERE id=?').get(id);
    const binding = () =>
      db
        .prepare(
          'SELECT id, entity_id, path, workspace_id FROM catalog_entity_files WHERE entity_id=?'
        )
        .get(id);
    expect((await reconcileWorkspaceEntitiesInMain(db, request)).errors).toEqual([]);
    expect(catalog()).toMatchObject({
      id,
      locator: `entity://page/${id}`,
      storage_type: 'database',
    });
    const originalPage = page();
    const originalBinding = binding();
    expect(originalBinding).toMatchObject({
      entity_id: id,
      path: join(workspaceRoot, 'Experiment'),
      workspace_id: 1,
    });

    const metadata = JSON.stringify({ schema: 'waypoint.notebook.v1', note: 'existing metadata' });
    db.prepare(
      "UPDATE catalog_entities SET locator=?, storage_type='file', metadata=? WHERE id=?"
    ).run(`entity://notebook/${id}`, metadata, id);
    expect((await reconcileWorkspaceEntitiesInMain(db, request)).errors).toEqual([]);
    expect(catalog()).toEqual({
      id,
      locator: `entity://page/${id}`,
      storage_type: 'database',
      metadata,
    });
    expect(page()).toEqual(originalPage);
    expect(binding()).toEqual(originalBinding);

    db.prepare('DELETE FROM entity_projection_sources WHERE entity_id=?').run(id);
    db.prepare("UPDATE catalog_entities SET locator=?, storage_type='file' WHERE id=?").run(
      `entity://notebook/${id}`,
      id
    );
    const unproven = catalog();
    expect((await reconcileWorkspaceEntitiesInMain(db, request)).errors).toEqual([
      { path: marker, message: expect.stringContaining('different locator') },
    ]);
    expect(catalog()).toEqual(unproven);
    expect(page()).toEqual(originalPage);
    expect(binding()).toEqual(originalBinding);
  });

  it('records notebook LIMS registration errors into result.errors instead of swallowing them', async () => {
    const metaPath = writeNotebookPackage('Collision', 'nb-collision', 'Collision', 'Notes');
    const scopedId = 'ws-reconcile-uuid::nb-collision';
    registerLimsEntityInDb(db, {
      id: scopedId,
      kind: 'oligo',
      name: 'Conflicting Oligo',
      fields: {
        sequence: { mode: 'inline', bases: 'ATGCATGCATGC', topology: 'linear', length: 12 },
      },
      workspaceId: 1,
      registrationStatus: 'registered',
    });

    const result = await reconcileWorkspaceEntitiesInMain(db, { workspaceRoot });
    expect(result.scanned).toBe(1);
    expect(result.reconciled).toBe(1);
    expect(result.errors).toEqual([
      {
        path: metaPath,
        message: expect.stringContaining('Notebook Registry identity belongs to another kind'),
      },
    ]);
  });

  it.each([false, true])(
    'rewrites a legacy Registry record once in the current format without changing content or history (%s)',
    async (archived) => {
      const schema = listLimsEntitySchemasInDb(db).find(
        ({ entityKind }) => entityKind === 'strain'
      );
      if (!schema) throw new Error('Strain schema is missing.');
      const snapshot = entityArtifactSchemaSnapshot(schema);
      const fields = {
        genotypeCanonical: 'recA1',
        artifact: { schema: ENTITY_ARTIFACT_SCHEMA, relativePath: 'records/legacy.entity.json' },
      };
      const registered = registerLimsEntityInDb(db, {
        id: 'legacy-strain',
        kind: 'strain',
        name: 'Legacy strain',
        fields,
        schemaRevisionId: snapshot.schemaRevisionId,
        schemaSnapshot: snapshot,
        workspaceId: 1,
      });
      refineLimsSchemaInDb(db, {
        schemaId: schema.schemaId,
        fields: [
          ...schema.fields,
          { key: 'laterRequired', label: 'Later required', type: 'text', required: true },
        ],
      });
      if (archived) archiveLimsEntityInDb(db, { id: registered.id });
      const path = join(workspaceRoot, fields.artifact.relativePath);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(
        path,
        JSON.stringify({
          schema: ENTITY_ARTIFACT_SCHEMA,
          id: registered.id,
          kind: 'strain',
          name: 'Legacy strain',
          fields,
          registrationStatus: registered.registrationStatus,
          domainStatus: null,
          relationships: [],
          topExtension: { retained: true },
          source: { type: 'manual', values: {}, sourceExtension: ['original'] },
        })
      );
      const state = () => ({
        preview: getLimsRegistryPreviewInDb(db, { entityId: registered.id }),
        audit: db.prepare('SELECT * FROM lims_audit ORDER BY event_seq').all(),
      });
      const before = state();
      const request = { workspaceRoot, candidatePaths: [path] };

      expect(await reconcileWorkspaceEntitiesInMain(db, request)).toMatchObject({
        conflicts: 0,
        errors: [],
      });
      const upgraded = readFileSync(path, 'utf8');
      expect(parseEntityArtifact(upgraded)).toMatchObject({
        schema: ENTITY_ARTIFACT_CURRENT_SCHEMA,
        schemaRevisionId: snapshot.schemaRevisionId,
        schemaSnapshot: before.preview.schemaSnapshot,
        archived,
        fields,
        topExtension: { retained: true },
        source: { sourceExtension: ['original'] },
      });
      expect(state()).toEqual(before);

      expect(await reconcileWorkspaceEntitiesInMain(db, request)).toMatchObject({
        reconciled: 0,
        conflicts: 0,
        errors: [],
      });
      expect(readFileSync(path, 'utf8')).toBe(upgraded);
      expect(state()).toEqual(before);
    }
  );

  it('detects projection-only conflicts when SQLite pages diverge from synchronized base', async () => {
    writeNotebookPackage('ConflictNote', 'nb-conflict', 'ConflictNote', 'Original');
    const initial = await reconcileWorkspaceEntitiesInMain(db, { workspaceRoot });
    const pageId = initial.updatedNotebooks![0];

    db.prepare('UPDATE pages SET title = ? WHERE id = ?').run('Edited In DB', pageId);

    const next = await reconcileWorkspaceEntitiesInMain(db, { workspaceRoot });
    expect(next.scanned).toBe(1);
    expect(next.reconciled).toBe(0);
    expect(next.conflicts).toBe(1);
    expect(next.conflictDetails?.[0]).toMatchObject({
      id: pageId,
      reason: 'projection-only',
    });
  });
});
