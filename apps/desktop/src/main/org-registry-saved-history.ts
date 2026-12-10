import { decodeBundleFileContent } from '@waypoint/share-bundle';
import { assertValidDesktopSyncLatestBundle } from './workspace-sync-bundle-integrity';
import type { DesktopSyncClient } from './desktop-sync-client';
import { listWorkspaceSyncHistory } from './workspace-sync-history';
import { createWorkspaceSyncProjectsClient } from './workspace-sync-projects';

interface SavedHistoryOptions {
  accountChanged: string;
  manifestChanged: string;
  bundleChanged: string;
  incompleteFile: string;
  oversizedFile: string;
  path?: string;
}

function selectFiles<T>(files: T[], path: string | undefined, pathOf: (file: T) => string) {
  if (path === undefined) return files;
  const match = files.find((file) => pathOf(file) === path);
  return match ? [match] : [];
}

export async function* savedProjectHistory(
  suppliedClient: DesktopSyncClient,
  accountId: string,
  workspaceId: string,
  options: SavedHistoryOptions
) {
  const assertAccount = () => suppliedClient.assertAccount?.(accountId);
  const client: DesktopSyncClient = {
    requestJson: (path, options) =>
      suppliedClient.requestJson(path, { ...options, expectedAccountId: accountId }),
    requestStream: (path, options) =>
      suppliedClient.requestStream(path, { ...options, expectedAccountId: accountId }),
    getAccountId: async () => {
      await assertAccount();
      return accountId;
    },
    assertAccount: async (expected) => {
      if (expected !== accountId) throw new Error(options.accountChanged);
      await assertAccount();
    },
  };
  const projects = createWorkspaceSyncProjectsClient(client);
  let beforeVersionNumber: number | undefined;
  do {
    const history = await listWorkspaceSyncHistory(
      workspaceId,
      { limit: 50, ...(beforeVersionNumber === undefined ? {} : { beforeVersionNumber }) },
      client
    );
    for (const version of history.versions) {
      if (version.representation === 'bundle_v1') {
        const detail = await projects.downloadVersion!(workspaceId, version.id);
        if (detail.version.contentSha256 !== version.contentSha256)
          throw new Error(options.bundleChanged);
        const bundle = assertValidDesktopSyncLatestBundle(detail);
        const files = selectFiles(bundle.files, options.path, (file) => file.relativePath).map(
          (file) => ({
            path: file.relativePath,
            sha256: file.sha256,
            sizeBytes: file.sizeBytes,
            read: async () => {
              const bytes = decodeBundleFileContent(file);
              return { bytes, received: bytes.byteLength };
            },
          })
        );
        yield { version, files };
      } else {
        const detail = await projects.downloadManifestVersion!(workspaceId, version.id);
        if (detail.version.contentSha256 !== version.contentSha256)
          throw new Error(options.manifestChanged);
        const files = selectFiles(detail.manifest.files, options.path, (file) => file.path).map(
          (file) => ({
            path: file.path,
            sha256: file.contentSha256,
            sizeBytes: file.sizeBytes,
            read: async () =>
              readSavedProjectFile(
                await projects.downloadManifestFile!(workspaceId, version.id, file),
                file.sizeBytes,
                options
              ),
          })
        );
        yield { version, files };
      }
    }
    beforeVersionNumber = history.nextBeforeVersionNumber ?? undefined;
  } while (beforeVersionNumber !== undefined);
}

async function readSavedProjectFile(
  response: Response,
  sizeBytes: number,
  options: SavedHistoryOptions
) {
  if (!response.ok || !response.body) throw new Error(options.incompleteFile);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      received += part.value.byteLength;
      if (received > sizeBytes) throw new Error(options.oversizedFile);
      chunks.push(part.value);
    }
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
  return { bytes: Buffer.concat(chunks), received };
}
