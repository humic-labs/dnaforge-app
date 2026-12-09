import type Database from 'better-sqlite3';
import { scientificHistoryWorkspaceIdentity } from './scientific-history-identity';

export interface StoredHistoryRecord {
  id: string;
  kind: string;
  canonicalJson: string;
}

export function readScientificHistoryRecords(db: Database.Database, workspaceId: number) {
  const identity = scientificHistoryWorkspaceIdentity(db, workspaceId);
  const records = db
    .prepare(
      'SELECT record_kind AS kind, record_id AS id, canonical_json AS canonicalJson FROM scientific_revision_records WHERE workspace_id = ? ORDER BY record_id'
    )
    .all(workspaceId) as StoredHistoryRecord[];
  const refs = db
    .prepare(
      'SELECT ref_name AS name, head FROM scientific_revision_refs WHERE workspace_id = ? ORDER BY ref_name'
    )
    .all(workspaceId) as { name: string; head: string | null }[];
  return { formatVersion: 1 as const, workspaceId: identity, records, refs };
}
