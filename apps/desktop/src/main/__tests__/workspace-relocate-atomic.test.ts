import {
  relocationFileReference,
  seedCatalogFile,
  seedIndexedFile,
  catalogFilePath,
  entityFileReferencePath,
} from './workspace-relocation-rows';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../auth/session-store', () => ({
  getActiveStoredSession: vi.fn(async () => null),
}));
import type Database from 'better-sqlite3';
import { createTestDb, insertWorkspaceRow } from './test-db';
import { ensureSchema } from '../schema';
import { registerLimsEntityInDb } from '../lims';
import { assertLimsProjectionReplayParityInDb } from '../lims-projection-rebuild';
import { relocateWorkspaceFileRefsInDb } from '../workspace-relocate';

function seedIndexedWithBinding(
  db: Database.Database,
  path: string
): { fileId: number; seqId: number } {
  const fileId = seedIndexedFile(db, path);
  const si = db
    .prepare(`INSERT INTO sequences (file_id, name, length) VALUES (?, 'S', 10)`)
    .run(fileId);
  const seqId = Number(si.lastInsertRowid);
  db.prepare(
    `INSERT INTO primers (id, name, sequence, length, created_at, updated_at) VALUES ('P','P','ACGT',4,0,0)`
  ).run();
  db.prepare(
    `INSERT INTO primer_bindings (id, primer_id, sequence_id, binding_start, binding_end, strand, created_at, updated_at)
     VALUES ('bnd','P',?,10,30,1,0,0)`
  ).run(seqId);
  return { fileId, seqId };
}
const indexedPathById = (db: Database.Database, id: number) =>
  (db.prepare(`SELECT path FROM indexed_files WHERE id=?`).get(id) as { path: string } | undefined)
    ?.path;
const updatedAuditCount = (db: Database.Database) =>
  (
    db.prepare(`SELECT COUNT(*) n FROM lims_audit WHERE event_type='entity_updated'`).get() as {
      n: number;
    }
  ).n;

describe('relocateWorkspaceFileRefsInDb — one atomic transaction', () => {
  let db: Database.Database;
  beforeEach(() => {
    db = createTestDb();
    db.pragma('foreign_keys = ON');
    ensureSchema(db, ':memory:');
    insertWorkspaceRow(db, 'W', '/w', 0, { id: 1 });
  });

  it('(a) a single-file move rebases catalog + indexed + LIMS together; the primer binding follows the sequence id', () => {
    const p = registerLimsEntityInDb(db, {
      workspaceId: 1,
      kind: 'plasmid',
      name: 'x',
      fields: { sequence: relocationFileReference('/w/old.gb') },
    });
    seedCatalogFile(db, '/w/old.gb');
    const { fileId, seqId } = seedIndexedWithBinding(db, '/w/old.gb');

    const counts = db.transaction(() =>
      relocateWorkspaceFileRefsInDb(db, {
        workspaceRoot: '/w',
        oldPath: '/w/old.gb',
        newPath: '/w/new.gb',
      })
    )();
    expect(counts.catalog.updated).toBe(1);
    expect(counts.indexed.indexedFilesMoved).toBe(1);
    expect(counts.lims.rebasedEntityIds).toEqual([p.id]);

    expect(catalogFilePath(db, '/w/old.gb')).toBe('/w/new.gb');
    expect(indexedPathById(db, fileId)).toBe('/w/new.gb');
    expect(entityFileReferencePath(db, p.id)).toBe('/w/new.gb');

    expect(db.prepare(`SELECT sequence_id FROM primer_bindings WHERE id='bnd'`).get()).toEqual({
      sequence_id: seqId,
    });
    expect((db.prepare(`PRAGMA foreign_key_check`).all() as unknown[]).length).toBe(0);
  });

  it('(b) a mid-LIMS throw rolls back catalog + indexed + LIMS — all-or-nothing, no leaked audit', () => {
    const a = registerLimsEntityInDb(db, {
      workspaceId: 1,
      kind: 'plasmid',
      name: 'a',
      fields: { sequence: relocationFileReference('/w/old.gb') },
    });

    registerLimsEntityInDb(db, {
      workspaceId: 1,
      kind: 'plasmid',
      name: 'b',
      fields: { sequence: relocationFileReference('/w/new.gb') },
    });
    seedCatalogFile(db, '/w/old.gb');
    const { fileId } = seedIndexedWithBinding(db, '/w/old.gb');
    const auditBefore = updatedAuditCount(db);

    expect(() =>
      db.transaction(() =>
        relocateWorkspaceFileRefsInDb(db, {
          workspaceRoot: '/w',
          oldPath: '/w/old.gb',
          newPath: '/w/new.gb',
        })
      )()
    ).toThrow(/already owned/i);

    expect(catalogFilePath(db, '/w/old.gb')).toBe('/w/old.gb');
    expect(indexedPathById(db, fileId)).toBe('/w/old.gb');
    expect(entityFileReferencePath(db, a.id)).toBe('/w/old.gb');
    expect(updatedAuditCount(db)).toBe(auditBefore);
    expect(() => assertLimsProjectionReplayParityInDb(db)).not.toThrow();
  });

  it('(c) a directory move rebases every descendant across all three systems', () => {
    const p1 = registerLimsEntityInDb(db, {
      workspaceId: 1,
      kind: 'plasmid',
      name: 'p1',
      fields: { sequence: relocationFileReference('/w/dir/a.gb') },
    });
    seedCatalogFile(db, '/w/dir/a.gb');
    const { fileId } = seedIndexedWithBinding(db, '/w/dir/sub/b.gb');

    db.transaction(() =>
      relocateWorkspaceFileRefsInDb(db, {
        workspaceRoot: '/w',
        oldPath: '/w/dir',
        newPath: '/w/moved',
      })
    )();
    expect(entityFileReferencePath(db, p1.id)).toBe('/w/moved/a.gb');
    expect(catalogFilePath(db, '/w/dir/a.gb')).toBe('/w/moved/a.gb');
    expect(indexedPathById(db, fileId)).toBe('/w/moved/sub/b.gb');
  });
});
