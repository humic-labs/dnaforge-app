import type Database from 'better-sqlite3';

export const relocationFileReference = (relPath: string, workspaceId?: number) => ({
  mode: 'file' as const,
  relPath,
  ...(workspaceId != null ? { workspaceId } : {}),
  topology: 'circular' as const,
  length: 10,
  contentHash: `sha256:${'a'.repeat(64)}`,
  sourceFormat: 'gb' as const,
});

export const seedCatalogFile = (db: Database.Database, path: string, portableId?: string): void => {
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

export const seedIndexedFile = (db: Database.Database, path: string): number => {
  const fi = db
    .prepare(
      `INSERT INTO indexed_files (workspace_id, path, name, extension, indexed_at) VALUES (1, ?, ?, 'gb', 0)`
    )
    .run(path, path.split('/').pop());
  return Number(fi.lastInsertRowid);
};

export const catalogFilePath = (db: Database.Database, oldPath: string) =>
  (
    db.prepare(`SELECT path FROM catalog_entity_files WHERE id=?`).get(`cf-${oldPath}`) as {
      path: string;
    }
  ).path;

export const entityFileReferencePath = (db: Database.Database, id: string) =>
  JSON.parse(
    (db.prepare(`SELECT fields FROM lims_entity WHERE id=?`).get(id) as { fields: string }).fields
  ).sequence.relPath as string;
