import type Database from 'better-sqlite3';
import {
  beginRegistrySnapshotTransfer,
  promoteRegistrySnapshot,
  stageRegistrySnapshotPage,
  type OrganizationRegistrySnapshotPage,
} from '../org-registry-snapshot-cache';
import {
  ORG_REGISTRY_SNAPSHOT_RECORDS,
  orgRegistryRecordId,
  type OrgRegistryCacheView,
} from '../org-registry-sync-cache';

export function seedOrgRegistrySnapshot(
  db: Database.Database,
  input: {
    orgId: string;
    accountId: string;
    clientId?: string;
    accessGeneration: string;
    cursor: number;
    now: number;
    snapshot: Partial<Omit<OrgRegistryCacheView, 'state'>>;
  }
): void {
  const context = { ...input, clientId: input.clientId ?? 'desktop:local' };
  const { snapshotId } = beginRegistrySnapshotTransfer(db, context);
  if (!snapshotId) throw new Error('Missing snapshot transfer ID.');
  const records: OrganizationRegistrySnapshotPage['records'] = [];
  for (const { key, type } of ORG_REGISTRY_SNAPSHOT_RECORDS) {
    for (const payload of input.snapshot[key] ?? []) {
      records.push({
        ordinal: records.length + 1,
        recordType: type,
        recordId: orgRegistryRecordId(type, payload),
        payload,
      });
    }
  }
  stageRegistrySnapshotPage(db, {
    ...context,
    page: {
      format: 'paged-v2',
      orgId: input.orgId,
      accessGeneration: input.accessGeneration,
      snapshotId,
      cursor: input.cursor,
      totalRecords: records.length,
      expiresAt: input.now + 60_000,
      after: 0,
      nextAfter: records.length,
      hasMore: false,
      records,
    },
  });
  promoteRegistrySnapshot(db, { ...context, snapshotId });
}
