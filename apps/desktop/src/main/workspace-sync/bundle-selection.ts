import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import type Database from 'better-sqlite3';
import type { ScientificCloudHistoryV1 } from '@waypoint/scientific-objects';
import {
  WORKSPACE_SYNC_MANIFEST_READ_LIMITS,
  classifyShareFile,
  decodeBundleFileContent,
  parseWorkspaceSyncManifest,
  validateWorkspaceSyncBundle,
  workspaceSyncResourceMediaType,
  type WorkspaceSyncBundle,
  type WorkspaceSyncBundleV3,
  type WorkspaceSyncManifestFileV1,
} from '@waypoint/share-bundle';
import { HOSTED_RESOURCE_BINDINGS_PATH } from '../../shared/hosted-resource-bindings';
import { DesktopSyncClientError } from '../desktop-sync-client';
import {
  receiveWorkspaceSyncBlob,
  verifyWorkspaceSyncBlob,
  workspaceSyncBlobPath,
} from '../workspace-sync-blob-cache';
import type {
  DesktopSyncManifestVersionResponse,
  DesktopSyncMaterializableVersion,
} from '../workspace-sync-project-types';
import { rehydrateWorkspaceSyncState } from '../workspace-sync-restore';

export interface BundleMetadataParseError {
  kind: 'notebook' | 'design';
  relativePath: string;
  message: string;
}

function badManifestResponse(message: string): DesktopSyncClientError {
  return new DesktopSyncClientError('BAD_RESPONSE', message, {
    retryable: true,
    terminal: false,
  });
}

export function remoteVersionPaths(latest: DesktopSyncMaterializableVersion): string[] {
  return 'bundle' in latest
    ? latest.bundle.files.map((file) => file.relativePath)
    : [HOSTED_RESOURCE_BINDINGS_PATH, ...latest.manifest.files.map((file) => file.path)];
}

export function remoteVersionExcludedSummary(
  latest: DesktopSyncMaterializableVersion
): WorkspaceSyncBundle['excludedSummary'] {
  if ('bundle' in latest) return latest.bundle.excludedSummary;
  return {
    unsupported: { count: 0, bytesApprox: 0 },
    'private-raw-data': { count: 0, bytesApprox: 0 },
    'reference-pointer': { count: 0, bytesApprox: 0 },
    'file-too-large': { count: 0, bytesApprox: 0 },
    'bundle-too-large': { count: 0, bytesApprox: 0 },
  };
}

export function validateWorkspaceSyncProjection(
  db: Database.Database,
  input: {
    workspaceId: number;
    workspaceRoot: string;
    nowMs: number;
    scientificHistoryFormat?: 1;
  }
): void {
  const rollbackValidation = new Error('WORKSPACE_SYNC_VALIDATION_ROLLBACK');
  try {
    db.transaction(() => {
      rehydrateWorkspaceSyncState(db, { ...input, strict: true });
      throw rollbackValidation;
    })();
  } catch (error) {
    if (error === rollbackValidation) return;
    throw error;
  }
}

export function selectBundleNotebookIds(
  bundle: WorkspaceSyncBundle,
  onParseError?: (error: BundleMetadataParseError) => void
): string[] {
  const ids: string[] = [];
  for (const file of bundle.files) {
    if (!file.relativePath.replaceAll('\\', '/').endsWith('/.forge/notebook.json')) continue;
    try {
      const parsed = JSON.parse(
        Buffer.from(decodeBundleFileContent(file)).toString('utf8')
      ) as unknown;
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        !Array.isArray(parsed) &&
        typeof (parsed as Record<string, unknown>).id === 'string'
      ) {
        ids.push((parsed as Record<string, string>).id);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(
        `[workspace-sync] Failed to parse notebook metadata in bundle at ${file.relativePath}: ${message}`
      );
      onParseError?.({ kind: 'notebook', relativePath: file.relativePath, message });
    }
  }
  return [...new Set(ids)];
}

export function selectBundleDesignIds(
  bundle: WorkspaceSyncBundle,
  onParseError?: (error: BundleMetadataParseError) => void
): string[] {
  const ids: string[] = [];
  for (const file of bundle.files) {
    if (!file.relativePath.replaceAll('\\', '/').toLowerCase().endsWith('.wpdesign.json')) {
      continue;
    }
    try {
      const parsed = JSON.parse(
        Buffer.from(decodeBundleFileContent(file)).toString('utf8')
      ) as unknown;
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        !Array.isArray(parsed) &&
        (parsed as Record<string, unknown>).schema === 'waypoint.design.v1' &&
        (parsed as Record<string, unknown>).kind === 'assembly-design' &&
        typeof (parsed as Record<string, unknown>).id === 'string'
      ) {
        ids.push((parsed as Record<string, string>).id);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(
        `[workspace-sync] Failed to parse design metadata in bundle at ${file.relativePath}: ${message}`
      );
      onParseError?.({ kind: 'design', relativePath: file.relativePath, message });
    }
  }
  return [...new Set(ids)];
}

export async function materializeManifestBlobBundle(input: {
  detail: DesktopSyncManifestVersionResponse;
  workspace: WorkspaceSyncBundle['workspace'];
  downloadFile: (file: WorkspaceSyncManifestFileV1) => Promise<Response>;
  signal?: AbortSignal;
  beforeFile?: () => Promise<void>;
  reuseAcceptedFile?: (file: WorkspaceSyncManifestFileV1) => Promise<boolean>;
  scientificHistory?: ScientificCloudHistoryV1;
}): Promise<WorkspaceSyncBundleV3> {
  const manifest = parseWorkspaceSyncManifest(input.detail.manifest);
  if (!manifest.ok) {
    throw badManifestResponse(`Workspace manifest is invalid: ${manifest.errors.join('; ')}`);
  }
  const files: WorkspaceSyncBundle['files'] = [];
  for (const file of manifest.manifest.files) {
    input.signal?.throwIfAborted();
    await input.beforeFile?.();
    const authority = /(?:^|\/)\.forge\/(?:plasmid|notebook|workspace)\.json$/u.test(file.path);
    if (authority && file.sizeBytes > 1024 * 1024) {
      throw new Error('Workspace authority metadata exceeds 1 MiB.');
    }
    const identity = { sha256: file.contentSha256, sizeBytes: file.sizeBytes };
    try {
      await verifyWorkspaceSyncBlob(identity, { signal: input.signal });
    } catch (error) {
      if (input.signal?.aborted) throw error;
      if (!(await input.reuseAcceptedFile?.(file))) {
        const response = await input.downloadFile(file);
        if (!response.body) throw new Error(`Manifest file download was empty for ${file.path}.`);
        const body = response.body;
        const chunks = async function* (): AsyncGenerator<Uint8Array> {
          const reader = body.getReader();
          try {
            for (;;) {
              const next = await reader.read();
              if (next.done) return;
              yield next.value;
            }
          } finally {
            reader.releaseLock();
          }
        };
        try {
          await receiveWorkspaceSyncBlob(chunks(), identity, { signal: input.signal });
        } finally {
          await body.cancel().catch(() => undefined);
        }
      }
    }
    const ordinary = classifyShareFile(
      file.path,
      file.sizeBytes,
      WORKSPACE_SYNC_MANIFEST_READ_LIMITS
    );

    const resourceType = input.scientificHistory
      ? file.contentType
      : ordinary.action === 'exclude' &&
          ordinary.reason === 'unsupported' &&
          !file.path.includes('/assets/')
        ? workspaceSyncResourceMediaType(file.path)
        : null;
    const kind =
      ordinary.action === 'include'
        ? ordinary.kind
        : resourceType
          ? 'workspace-resource'
          : file.path.includes('/assets/')
            ? 'notebook'
            : 'assembly-sidecar';
    files.push({
      id: createHash('sha256').update(file.path).digest('hex').slice(0, 32),
      relativePath: file.path,
      name: basename(file.path),
      kind,
      contentType:
        ordinary.action === 'include' ? ordinary.contentType : (resourceType ?? file.contentType),
      sizeBytes: file.sizeBytes,
      sha256: file.contentSha256,
      content: authority
        ? new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
            await readFile(await workspaceSyncBlobPath(file.contentSha256))
          )
        : '',
      ...(authority ? {} : { encoding: 'blob' as const }),
    });
  }
  const bundle: WorkspaceSyncBundleV3 = {
    schemaVersion: 3,
    capturedAt: input.detail.version.createdAt,
    workspace: input.workspace,
    files,
    excludedSummary: {
      unsupported: { count: 0, bytesApprox: 0 },
      'private-raw-data': { count: 0, bytesApprox: 0 },
      'reference-pointer': { count: 0, bytesApprox: 0 },
      'file-too-large': { count: 0, bytesApprox: 0 },
      'bundle-too-large': { count: 0, bytesApprox: 0 },
    },
    limits: WORKSPACE_SYNC_MANIFEST_READ_LIMITS,
    provenance: {
      source: 'dnaforge-desktop',
      appVersion: 'manifest-v1',
      contentSha256: input.detail.version.contentSha256,
    },
  };

  const parsed = validateWorkspaceSyncBundle({
    ...bundle,
    files: files.filter((file) => file.kind !== 'workspace-resource'),
  });
  if (!parsed.ok) {
    throw badManifestResponse(`Workspace manifest is not restorable: ${parsed.errors.join('; ')}`);
  }
  return bundle;
}
