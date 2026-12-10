import { vi } from 'vitest';
import { createHash } from 'node:crypto';
import { parseScientificCloudHistory } from '@waypoint/scientific-objects';
import { defineBlob } from '@waypoint/workspace-revisions';
import {
  workspaceSyncManifestHashInput,
  type WorkspaceSyncManifestV1,
} from '@waypoint/share-bundle';
import { workspaceSyncScientificContentSha256 } from '../workspace-sync-scientific-history';
import type { DesktopSyncClient, DesktopSyncRequestOptions } from '../desktop-sync-client';

export function savedHistoryVersion(
  workspaceId: string,
  versionNumber: number,
  manifest: WorkspaceSyncManifestV1,
  scientific = false
) {
  const id = `60000000-0000-4000-8000-${String(versionNumber).padStart(12, '0')}`;
  const fileManifestSha256 = createHash('sha256')
    .update(workspaceSyncManifestHashInput(manifest))
    .digest('hex');
  const scientificHistory = parseScientificCloudHistory({
    formatVersion: 1,
    logicalWorkspaceId: workspaceId,
    acceptedHead: null,
    archive: defineBlob(new TextEncoder().encode('fixture archive')),
  });
  const version = {
    id,
    versionNumber,
    representation: scientific ? ('scientific_manifest_v1' as const) : ('manifest_v1' as const),
    ...(scientific ? { fileManifestSha256 } : {}),
    manifestSchemaVersion: 1,
    contentSha256: scientific
      ? workspaceSyncScientificContentSha256(fileManifestSha256, scientificHistory)
      : fileManifestSha256,
    sizeBytes: manifest.files.reduce((sum, file) => sum + file.sizeBytes, 0),
    fileCount: manifest.files.length,
    createdAt: '2026-10-01T00:00:00.000Z',
    finalizedAt: '2026-10-01T00:00:01.000Z',
    createdBy: null,
  };
  return {
    version,
    manifest,
    workspaceId,
    ...(scientific
      ? { scientificHistory, fileManifestSha256, scientificBlobRefs: [scientificHistory.archive] }
      : {}),
  };
}

export function savedHistoryClient<Version extends { version: { id: string } }>(
  workspaceId: string,
  initialAccount: string,
  otherAccount: string,
  older: Version,
  latest: Version,
  responseFor: (version: Version, path: string) => Response
) {
  const requests: Array<{ path: string; options: DesktopSyncRequestOptions }> = [];
  let accountId = initialAccount;
  const assertAccount = vi.fn(async (expected: string) => {
    if (expected !== accountId) throw new Error('The active account changed');
  });
  const requestStream = vi.fn(async (path: string, options: DesktopSyncRequestOptions) => {
    requests.push({ path, options });
    return responseFor(path.includes(older.version.id) ? older : latest, path);
  });
  const client: DesktopSyncClient = {
    getAccountId: async () => accountId,
    assertAccount,
    requestStream,
    requestJson: async <T>(path: string, options: DesktopSyncRequestOptions) => {
      requests.push({ path, options });
      if (path.endsWith('/manifest'))
        return (path.includes(older.version.id) ? older : latest) as unknown as T;
      return {
        workspaceId,
        versions: path.includes('beforeVersionNumber=2') ? [older.version] : [latest.version],
        nextBeforeVersionNumber: path.includes('beforeVersionNumber=2') ? null : 2,
      } as T;
    },
  };
  return {
    client,
    requests,
    requestStream,
    switchAccount: () => {
      accountId = otherAccount;
    },
  };
}
