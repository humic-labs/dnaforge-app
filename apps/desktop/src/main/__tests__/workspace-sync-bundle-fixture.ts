import { createHash } from 'node:crypto';
import {
  resolveWorkspaceSyncBundleLimits,
  workspaceSyncBundleHashInput,
  type WorkspaceSyncBundle,
  type WorkspaceSyncBundleV1,
  type WorkspaceSyncFile,
} from '@waypoint/share-bundle';
import type { WorkspaceSyncSnapshot } from '../workspace-sync-snapshotter';

export function syncTextFile(
  id: string,
  relativePath: string,
  kind: WorkspaceSyncFile['kind'],
  content: string,
  contentType = 'text/plain'
): WorkspaceSyncFile {
  return {
    id,
    relativePath,
    name: relativePath.split('/').at(-1) ?? relativePath,
    kind,
    contentType,
    sizeBytes: Buffer.byteLength(content, 'utf8'),
    sha256: createHash('sha256').update(content, 'utf8').digest('hex'),
    content,
  };
}

type BundleOptions = Partial<Pick<WorkspaceSyncBundleV1, 'capturedAt' | 'workspace' | 'limits'>> & {
  appVersion?: string;
  contentSha256?: string;
};

export function syncBundle(
  files: WorkspaceSyncFile[],
  options: BundleOptions = {}
): WorkspaceSyncBundleV1 {
  return {
    schemaVersion: 1,
    capturedAt: options.capturedAt ?? '2026-07-08T00:00:00.000Z',
    workspace: options.workspace ?? { id: 'workspace-a', name: 'Project A' },
    files,
    excludedSummary: {
      unsupported: { count: 0, bytesApprox: 0 },
      'private-raw-data': { count: 0, bytesApprox: 0 },
      'reference-pointer': { count: 0, bytesApprox: 0 },
      'file-too-large': { count: 0, bytesApprox: 0 },
      'bundle-too-large': { count: 0, bytesApprox: 0 },
    },
    limits: options.limits ?? {
      maxFileBytes: 2 * 1024 * 1024,
      maxBundleBytes: 10 * 1024 * 1024,
      maxFiles: 500,
    },
    provenance: {
      source: 'dnaforge-desktop',
      appVersion: options.appVersion ?? '0.4.0',
      contentSha256: options.contentSha256 ?? '0'.repeat(64),
    },
  };
}

export function testSnapshot(content: string): WorkspaceSyncSnapshot {
  const file = syncTextFile('file-a', 'design.gb', 'genbank', content);
  const bundle = syncBundle([file], {
    capturedAt: '2026-08-25T00:00:00.000Z',
    appVersion: '0.8.1',
    limits: resolveWorkspaceSyncBundleLimits(),
  });
  const contentSha256 = createHash('sha256')
    .update(workspaceSyncBundleHashInput(bundle), 'utf8')
    .digest('hex');
  bundle.provenance.contentSha256 = contentSha256;
  return {
    workspaceId: 1,
    workspaceUuid: 'workspace-a',
    repoPath: '/managed/workspace-a/repo',
    bundle,
    contentSha256,
    bundleSizeBytes: Buffer.byteLength(JSON.stringify(bundle), 'utf8'),
    includedFileCount: 1,
    includedBytes: file.sizeBytes,
    excludedSummary: bundle.excludedSummary,
    statusExcludedSummary: {
      unsupportedCount: 0,
      privateRawDataCount: 0,
      referencePointerCount: 0,
      fileTooLargeCount: 0,
      bundleTooLargeCount: 0,
    },
  };
}

export function bundleVersion(
  bundle: WorkspaceSyncBundle,
  id: string,
  versionNumber: number,
  createdAt = '2026-07-08T00:00:00.000Z'
) {
  return {
    id,
    versionNumber,
    contentSha256: bundle.provenance.contentSha256,
    sizeBytes: Buffer.byteLength(JSON.stringify(bundle), 'utf8'),
    fileCount: bundle.files.length,
    createdAt,
  };
}
