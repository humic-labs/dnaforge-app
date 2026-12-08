import type Database from 'better-sqlite3';
import { WORKSPACE_SCOPE_SEP } from '../shared/workspace-scoped-identity';
import type { CatalogFileContent } from './workspace-git/convert-tree-to-packages';

export function catalogSequenceIdForPath(db: Database.Database, path: string): string | undefined {
  const rows = db
    .prepare(
      `SELECT DISTINCT f.entity_id
         FROM catalog_entity_files f
         JOIN catalog_entities e ON e.id = f.entity_id
        WHERE f.path = ?
          AND f.status IN ('current', 'missing')
          AND e.type = 'sequence'`
    )
    .all(path) as Array<{ entity_id: string }>;
  if (rows.length !== 1) return undefined;
  const entityId = rows[0].entity_id;
  return entityId.includes(WORKSPACE_SCOPE_SEP) ? undefined : entityId;
}

export function catalogContentForPath(
  db: Database.Database,
  path: string
): CatalogFileContent | undefined {
  const row = db
    .prepare(
      `SELECT content_hash, size_bytes
         FROM catalog_entity_files
        WHERE path = ?
          AND status IN ('current', 'missing')
          AND content_hash IS NOT NULL`
    )
    .get(path) as { content_hash: string; size_bytes: number | null } | undefined;
  return row ? { contentHash: row.content_hash, sizeBytes: row.size_bytes } : undefined;
}
