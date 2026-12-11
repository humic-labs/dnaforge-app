import type { WorkspaceSyncStoragePolicy } from '@waypoint/share-bundle';
import type { Mock } from 'vitest';

export const testUploadStoragePolicy: WorkspaceSyncStoragePolicy = {
  schemaVersion: 1,
  policyKey: 'test-expanded',
  revision: 1,
  maxFileBytes: 12 * 1024 ** 3,
  maxProjectBytes: 120 * 1024 ** 3,
  maxFiles: 2000,
  storageQuotaBytes: 240 * 1024 ** 3,
};

export function readyUploadVersion(
  id: string,
  versionNumber: number,
  contentSha256: string,
  sizeBytes: number,
  fileCount: number
) {
  return {
    status: 'ready' as const,
    workspaceId: 'remote-workspace-a',
    version: {
      id,
      versionNumber,
      contentSha256,
      sizeBytes,
      fileCount,
      createdAt: '2026-07-08T00:00:00.000Z',
    },
  };
}

export function holdNextUpload<Result>(createVersion: Mock, response: () => Result) {
  const started = Promise.withResolvers<void>();
  let finish: ((result: Result) => void) | undefined;
  createVersion.mockImplementationOnce(
    () =>
      new Promise<Result>((resolve) => {
        finish = resolve;
        started.resolve();
      })
  );
  return {
    started: started.promise,
    release() {
      if (!finish) throw new Error('The expected upload has not started.');
      finish(response());
    },
  };
}
