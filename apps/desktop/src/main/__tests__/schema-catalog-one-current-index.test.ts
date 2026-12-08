import '../../test/fixtures/database-electron';
import { describe, expect, vi } from 'vitest';
import type Database from 'better-sqlite3';
import { historicalMigrationTest, migrateDatabase } from './schema-migration-fixture';

vi.mock('../analytics', () => ({ trackEvent: vi.fn() }));

const it = historicalMigrationTest(
  16,
  `
      CREATE TABLE workspaces (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL, path TEXT NOT NULL UNIQUE,
        repo_uuid TEXT, origin_path TEXT, archived_at INTEGER, trashed_at INTEGER,
        created_at INTEGER NOT NULL, last_opened_at INTEGER
      );
    CREATE TABLE catalog_entities (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      name TEXT NOT NULL,
      locator TEXT NOT NULL UNIQUE,
      storage_type TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      workspace_id INTEGER,
      metadata TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE catalog_entity_files (
      id TEXT PRIMARY KEY,
      entity_id TEXT NOT NULL REFERENCES catalog_entities(id) ON DELETE CASCADE,
      workspace_id INTEGER,
      path TEXT NOT NULL UNIQUE,
      relative_path TEXT,
      file_kind TEXT NOT NULL,
      content_hash TEXT,
      size_bytes INTEGER,
      modified_at INTEGER,
      status TEXT NOT NULL DEFAULT 'current',
      last_seen_at INTEGER,
      missing_since INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE catalog_entity_events (
      id TEXT PRIMARY KEY,
      entity_id TEXT NOT NULL,
      event_type TEXT NOT NULL,
      actor TEXT NOT NULL DEFAULT 'user',
      summary TEXT,
      payload TEXT,
      created_at INTEGER NOT NULL
    );
  `
);

type FileSeed = readonly [id: string, path: string, status?: 'current' | 'historical'];
type CatalogSeed = Record<string, FileSeed[]>;

function migrateBindings(db: Database.Database, entities: CatalogSeed, currentIds: string[]) {
  const insertEntity =
    db.prepare(`INSERT INTO catalog_entities (id, type, name, locator, storage_type, status, created_at, updated_at)
    VALUES (?, 'notebook', ?, ?, 'file', 'active', 0, 0)`);
  const insertFile =
    db.prepare(`INSERT INTO catalog_entity_files (id, entity_id, path, file_kind, status, created_at, updated_at)
    VALUES (?, ?, ?, 'notebook', ?, 0, 0)`);
  const expected: string[][] = [];
  for (const [entityId, files] of Object.entries(entities)) {
    insertEntity.run(entityId, entityId, `locator:${entityId}`);
    for (const [id, path, status = 'current'] of files) {
      insertFile.run(id, entityId, path, status);
      expected.push([id, entityId, path, currentIds.includes(id) ? 'current' : 'historical']);
    }
  }
  const rows = db.prepare('SELECT id, entity_id, path, status FROM catalog_entity_files').raw();
  const index = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name=?").pluck();
  const check = () => {
    migrateDatabase(db);
    const after = rows.all();
    expect(after).toHaveLength(expected.length);
    expect(after).toEqual(expect.arrayContaining(expected));
    expect(index.get('idx_catalog_entity_files_one_current')).toBe(
      'idx_catalog_entity_files_one_current'
    );
  };
  check();
  return check;
}

describe('migrateToV17 — one-current-binding dedup + partial unique index', () => {
  const copiedNotebooks: FileSeed[] = [
    ['f1', '/ws/Nb 2/.forge/notebook.json'],
    ['f2', '/ws/notebooks/Nb/.forge/notebook.json'],
  ];

  it('collapses multiple current bindings to the canonical one, keeping the notebooks/ path', ({
    db,
  }) => {
    const files: FileSeed[] = [...copiedNotebooks, ['f3', '/ws/Nb 3/.forge/notebook.json']];
    migrateBindings(db, { 'ent-nb': files }, ['f2']);
  });

  it('with no notebooks/ path, the lexicographically-first survives', ({ db }) => {
    const files: FileSeed[] = [
      ['a', '/ws/zeta.gb'],
      ['b', '/ws/alpha.gb'],
      ['c', '/ws/mid.gb'],
    ];
    migrateBindings(db, { 'ent-x': files }, ['b']);
  });

  it('the partial unique index structurally REJECTS a second current binding', ({ db }) => {
    migrateBindings(db, { 'ent-a': [['only', '/ws/a.gb']] }, ['only']);
    const insert =
      db.prepare(`INSERT INTO catalog_entity_files (id, entity_id, path, file_kind, status, created_at, updated_at)
      VALUES (?, 'ent-a', ?, 'sequence', ?, 0, 0)`);
    expect(() => insert.run('dup', '/ws/a-2.gb', 'current')).toThrow(/UNIQUE constraint failed/i);
    insert.run('hist', '/ws/a-3.gb', 'historical');
    expect(() =>
      db.prepare("UPDATE catalog_entity_files SET status = 'current' WHERE id='hist'").run()
    ).toThrow(/UNIQUE constraint failed/i);
  });

  it('is idempotent — a second ensureSchema demotes nothing and keeps the index', ({ db }) => {
    const checkAgain = migrateBindings(db, { 'ent-nb': copiedNotebooks }, ['f2']);
    checkAgain();
  });

  it('leaves adversarial shapes untouched: all-historical, single-current, zero-row entities', ({
    db,
  }) => {
    const entities: CatalogSeed = {
      'ent-allhist': [
        ['h1', '/ws/h1.gb', 'historical'],
        ['h2', '/ws/h2.gb', 'historical'],
      ],
      'ent-single': [['s1', '/ws/s1.gb', 'current']],
      'ent-empty': [],
    };
    migrateBindings(db, entities, ['s1']);
  });

  it('does not brick on a large duplicate set (50 current bindings collapse to 1)', ({ db }) => {
    const files = Array.from(
      { length: 50 },
      (_, i): FileSeed => [`big-${i}`, `/ws/copy-${String(i).padStart(3, '0')}.gb`]
    );
    migrateBindings(db, { 'ent-big': files }, ['big-0']);
  });

  it('preserves every path + entity_id across the migration (only status changes)', ({ db }) => {
    const entities: CatalogSeed = {
      'ent-nb': copiedNotebooks,
      'ent-seq': [['g1', '/ws/plasmid.gb']],
    };
    migrateBindings(db, entities, ['f2', 'g1']);
  });
});
