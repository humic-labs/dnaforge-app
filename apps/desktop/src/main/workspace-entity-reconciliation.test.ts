// @vitest-environment node
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildNotebookPackageMetadata,
  serializeNotebookPackageMetadata,
} from '../db/notebook-package';
import { serializeNotebookMarkdown } from '../db/notebook-markdown-codec';
import { createTestDb } from './__tests__/test-db';
import { ensureSchema } from './schema';
import { seedLimsBuiltinsInDb } from './lims-engine-core';
import { queryLimsEntitiesInDb, registerLimsEntityInDb } from './lims';
import { reconcileWorkspaceEntitiesInMain } from './workspace-entity-reconciliation';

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
