import { createHash } from 'node:crypto';
import { lstat, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BlobRef } from '@waypoint/workspace-revisions';
import {
  DESKTOP_SYNC_MANIFEST_JSON_MAX_BYTES,
  parseWorkspaceSyncManifest,
  workspaceSyncManifestHashInput,
  type WorkspaceSyncBundle,
  type WorkspaceSyncManifestFileV1,
  type WorkspaceSyncStoragePolicy,
} from '@waypoint/share-bundle';
import type { WorkspaceSyncProjectSummary } from '../../shared/workspace-sync-ipc';
import {
  DesktopSyncClientError,
  MAX_DESKTOP_SYNC_LATEST_RESPONSE_BYTES,
  createDesktopSyncClient,
  type DesktopSyncClient,
} from '../desktop-sync-client';
import { downloadScientificWorkspaceCloudHistory } from '../scientific-cloud-transfer';
import { convertTreeToPlasmidPackages } from '../workspace-git/convert-tree-to-packages';
import { captureWorkspaceSyncBlob } from '../workspace-sync-blob-cache';
import {
  assertValidDesktopSyncLatestBundle,
  markDesktopSyncLatestBundleValidated,
  parseDesktopSyncVersionAuthor,
} from '../workspace-sync-bundle-integrity';
import { parseAndValidateDesktopSyncLatestInDedicatedWorker } from '../workspace-sync-latest-worker-client';
import type {
  DesktopSyncLatestVersionResponse,
  DesktopSyncManifestVersionResponse,
  DesktopSyncMaterializableVersion,
  DesktopSyncWorkspaceAccessResponse,
  DesktopSyncWorkspaceSummaryResponse,
} from '../workspace-sync-project-types';
import { isWorkspaceSyncRemoteUuid } from '../workspace-sync-remote-id';
import { validateWorkspaceSyncReplicaPaths } from '../workspace-sync-replica-files';
import {
  parseScientificCloudResourceIdentities,
  parseWorkspaceSyncScientificHistoryMetadata,
  workspaceSyncScientificContentSha256,
} from '../workspace-sync-scientific-history';
import { readWorkspaceSyncStoragePolicy } from '../workspace-sync-storage-policy';
import { materializeManifestBlobBundle } from './bundle-selection';
import {
  isNodeError,
  materializeWorkspaceSyncBundleFiles,
  resolvePathWithVerifiedParent,
} from './replica-fs';

export interface WorkspaceSyncProjectsClient {
  readonly supportsScientificHistory?: boolean;
  assertAccount?(accountId: string): Promise<void>;
  readStoragePolicy?(
    remoteWorkspaceId: string,
    expectedAccountId: string
  ): Promise<WorkspaceSyncStoragePolicy>;
  readVersionPaths?(
    remoteWorkspaceId: string,
    versionId: string,
    signal?: AbortSignal
  ): Promise<string[]>;
  listWorkspaces(signal?: AbortSignal): Promise<DesktopSyncWorkspaceSummaryResponse[]>;
  downloadLatest(
    remoteWorkspaceId: string,
    signal?: AbortSignal
  ): Promise<DesktopSyncLatestVersionResponse>;
  downloadLatestForRestore?(
    remoteWorkspaceId: string,
    signal?: AbortSignal
  ): Promise<DesktopSyncMaterializableVersion>;
  downloadVersion?(
    remoteWorkspaceId: string,
    versionId: string,
    signal?: AbortSignal
  ): Promise<DesktopSyncLatestVersionResponse>;
  downloadManifestVersion?(
    remoteWorkspaceId: string,
    versionId: string,
    signal?: AbortSignal
  ): Promise<DesktopSyncManifestVersionResponse>;
  downloadManifestFile?(
    remoteWorkspaceId: string,
    versionId: string,
    file: WorkspaceSyncManifestFileV1,
    signal?: AbortSignal,
    expectedAccountId?: string
  ): Promise<Response>;
  downloadScientificHistoryBlob?(
    remoteWorkspaceId: string,
    versionId: string,
    blob: BlobRef,
    signal?: AbortSignal,
    expectedAccountId?: string
  ): Promise<Response>;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function invalidDesktopSyncResponse(message: string): DesktopSyncClientError {
  return new DesktopSyncClientError('BAD_RESPONSE', message, {
    retryable: true,
    terminal: false,
  });
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function parseTime(value: string): number {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function remoteAccess(
  workspace: Pick<DesktopSyncWorkspaceSummaryResponse, 'access' | 'owner'>
): DesktopSyncWorkspaceAccessResponse {
  if (workspace.access) return workspace.access;
  return workspace.owner.kind === 'org'
    ? { role: 'owner', source: 'org_admin', orgId: workspace.owner.orgId }
    : { role: 'owner', source: 'owner', orgId: null };
}

export function toProjectSummary(
  workspace: DesktopSyncWorkspaceSummaryResponse
): WorkspaceSyncProjectSummary {
  const access = remoteAccess(workspace);
  return {
    remoteWorkspaceId: workspace.workspaceId,
    displayName: workspace.displayName,
    ownerAccountId: workspace.owner.kind === 'personal' ? workspace.owner.accountId : '',
    ownerOrgId: workspace.owner.kind === 'org' ? workspace.owner.orgId : null,
    ownerDisplayName:
      workspace.ownerDisplayName ?? (workspace.owner.kind === 'org' ? 'Organization' : 'Personal'),
    accessRole: access.role,
    accessSource: access.source,
    accessOrgId: access.orgId,
    latestVersionId: workspace.latest.versionId,
    latestVersionNumber: workspace.latest.versionNumber,
    updatedAt: parseTime(workspace.updatedAt),
  };
}

export function versionAuthorDisplay(
  author: { accountId: string; email: string | null; displayName: string | null } | null | undefined
): string | null {
  if (!author) return null;
  return author.displayName ?? author.email ?? author.accountId;
}

function parseDesktopSyncManifestVersionDescriptor(
  version: Record<string, unknown>,
  expectedVersionId: string
): DesktopSyncManifestVersionResponse['version'] {
  if (
    version.id !== expectedVersionId ||
    (version.representation !== 'manifest_v1' &&
      version.representation !== 'scientific_manifest_v1') ||
    (version.representation === 'scientific_manifest_v1' &&
      (typeof version.fileManifestSha256 !== 'string' ||
        !/^[a-f0-9]{64}$/u.test(version.fileManifestSha256))) ||
    version.manifestSchemaVersion !== 1 ||
    !isNonNegativeInteger(version.versionNumber) ||
    typeof version.contentSha256 !== 'string' ||
    !/^[a-f0-9]{64}$/u.test(version.contentSha256) ||
    !isNonNegativeInteger(version.sizeBytes) ||
    !isNonNegativeInteger(version.fileCount) ||
    typeof version.createdAt !== 'string' ||
    Number.isNaN(Date.parse(version.createdAt)) ||
    typeof version.finalizedAt !== 'string' ||
    Number.isNaN(Date.parse(version.finalizedAt))
  ) {
    throw invalidDesktopSyncResponse('Desktop sync returned an invalid workspace manifest.');
  }
  return {
    id: expectedVersionId,
    versionNumber: version.versionNumber,
    contentSha256: version.contentSha256,
    sizeBytes: version.sizeBytes,
    fileCount: version.fileCount,
    createdAt: version.createdAt,
    representation: version.representation,
    ...(version.representation === 'scientific_manifest_v1'
      ? { fileManifestSha256: version.fileManifestSha256 as string }
      : {}),
    manifestSchemaVersion: 1,
    finalizedAt: version.finalizedAt,
    ...(version.createdBy !== undefined
      ? { createdBy: parseDesktopSyncVersionAuthor(version.createdBy) }
      : {}),
  };
}

export function parseDesktopSyncManifestVersionResponse(
  value: unknown,
  expectedWorkspaceId: string,
  expectedVersionId: string
): DesktopSyncManifestVersionResponse {
  if (!isRecord(value) || !isRecord(value.version) || value.workspaceId !== expectedWorkspaceId) {
    throw invalidDesktopSyncResponse('Desktop sync returned an invalid workspace manifest.');
  }
  const parsed = parseWorkspaceSyncManifest(value.manifest);
  if (!parsed.ok) {
    throw invalidDesktopSyncResponse('Desktop sync returned an invalid workspace manifest.');
  }
  const version = parseDesktopSyncManifestVersionDescriptor(value.version, expectedVersionId);
  const manifestSha256 = createHash('sha256')
    .update(workspaceSyncManifestHashInput(parsed.manifest), 'utf8')
    .digest('hex');
  const manifestBytes = parsed.manifest.files.reduce((total, file) => total + file.sizeBytes, 0);
  const scientific =
    version.representation === 'scientific_manifest_v1'
      ? parseWorkspaceSyncScientificHistoryMetadata(
          {
            scientificHistory: value.scientificHistory,
            scientificBlobRefs: value.scientificBlobRefs,
            fileManifestSha256: version.fileManifestSha256,
          },
          manifestSha256
        )
      : null;
  if (
    (!scientific &&
      (value.scientificHistory !== undefined || value.scientificBlobRefs !== undefined)) ||
    (version.representation === 'scientific_manifest_v1' && !scientific)
  )
    throw invalidDesktopSyncResponse(
      'Desktop sync returned incomplete or downgraded scientific authority.'
    );
  if (
    version.fileCount !== parsed.manifest.files.length ||
    version.sizeBytes !== manifestBytes ||
    version.contentSha256 !==
      (scientific
        ? workspaceSyncScientificContentSha256(manifestSha256, scientific.scientificHistory)
        : manifestSha256)
  ) {
    throw invalidDesktopSyncResponse('Desktop sync returned an inconsistent workspace manifest.');
  }
  if (!Array.isArray(value.resourceIdentities)) {
    throw invalidDesktopSyncResponse('Desktop sync returned invalid resource identities.');
  }
  const resources = scientific
    ? parseScientificCloudResourceIdentities(value.resourceIdentities, parsed.manifest)
    : value.resourceIdentities.map((candidate) => {
        if (
          !isRecord(candidate) ||
          typeof candidate.path !== 'string' ||
          typeof candidate.resourceId !== 'string' ||
          !isWorkspaceSyncRemoteUuid(candidate.resourceId)
        ) {
          throw invalidDesktopSyncResponse('Desktop sync returned invalid resource identities.');
        }
        return { path: candidate.path, resourceId: candidate.resourceId };
      });
  const paths = new Set(parsed.manifest.files.map((file) => file.path));
  if (
    resources.length !== paths.size ||
    new Set(resources.map((resource) => resource.path)).size !== resources.length ||
    new Set(resources.map((resource) => resource.resourceId)).size !== resources.length ||
    resources.some((resource) => !paths.has(resource.path))
  ) {
    throw invalidDesktopSyncResponse('Desktop sync returned inconsistent resource identities.');
  }
  return {
    workspaceId: expectedWorkspaceId,
    version,
    manifest: parsed.manifest,
    resourceIdentities: resources,
    ...(scientific
      ? {
          scientificHistory: scientific.scientificHistory,
          scientificBlobRefs: scientific.scientificBlobRefs,
        }
      : {}),
  };
}

function isWorkspaceSummaryResponse(value: unknown): value is DesktopSyncWorkspaceSummaryResponse {
  if (!isRecord(value) || !isRecord(value.owner) || !isRecord(value.latest)) return false;
  const owner = value.owner;
  const validOwner =
    (owner.kind === 'personal' && isNonEmptyString(owner.accountId)) ||
    (owner.kind === 'org' && isNonEmptyString(owner.orgId));
  const validAccess =
    value.access === undefined ||
    (isRecord(value.access) &&
      (value.access.role === 'viewer' ||
        value.access.role === 'editor' ||
        value.access.role === 'manager' ||
        value.access.role === 'owner') &&
      (value.access.source === 'owner' ||
        value.access.source === 'org_admin' ||
        value.access.source === 'direct' ||
        value.access.source === 'org_audience') &&
      (value.access.orgId === null ||
        value.access.orgId === undefined ||
        isNonEmptyString(value.access.orgId)));
  const validOwnerDisplayName =
    value.ownerDisplayName === undefined || isNonEmptyString(value.ownerDisplayName);
  return (
    validAccess &&
    validOwnerDisplayName &&
    isWorkspaceSyncRemoteUuid(value.workspaceId) &&
    isNonEmptyString(value.clientWorkspaceId) &&
    isNonEmptyString(value.displayName) &&
    validOwner &&
    (value.latest.versionId === null || isWorkspaceSyncRemoteUuid(value.latest.versionId)) &&
    isNonNegativeInteger(value.latest.versionNumber) &&
    (value.latest.contentSha256 === null || typeof value.latest.contentSha256 === 'string') &&
    isNonNegativeInteger(value.storageBytesUsed) &&
    isNonNegativeInteger(value.versionCount) &&
    isNonEmptyString(value.updatedAt) &&
    isNonEmptyString(value.lastSeenAt) &&
    isNonEmptyString(value.deviceId)
  );
}

function isWorkspaceListResponse(
  value: unknown
): value is { workspaces: DesktopSyncWorkspaceSummaryResponse[] } {
  return (
    isRecord(value) &&
    Array.isArray(value.workspaces) &&
    value.workspaces.every(isWorkspaceSummaryResponse)
  );
}

export function scientificManifestDetail(
  latest: DesktopSyncMaterializableVersion
): DesktopSyncManifestVersionResponse | null {
  if (!('manifest' in latest) || latest.version.representation !== 'scientific_manifest_v1')
    return null;
  return parseDesktopSyncManifestVersionResponse(latest, latest.workspaceId, latest.version.id);
}

export async function downloadLatestMaterializableVersion(
  client: WorkspaceSyncProjectsClient,
  remote: DesktopSyncWorkspaceSummaryResponse,
  signal?: AbortSignal
): Promise<DesktopSyncMaterializableVersion> {
  if (client.supportsScientificHistory && client.downloadLatestForRestore) {
    const latest = await client.downloadLatestForRestore(remote.workspaceId, signal);
    return scientificManifestDetail(latest) ?? latest;
  }
  try {
    const bundleVersion = await client.downloadLatest(remote.workspaceId, signal);
    return {
      ...bundleVersion,
      bundle: assertValidDesktopSyncLatestBundle(bundleVersion),
    };
  } catch (error) {
    if (!(error instanceof DesktopSyncClientError) || error.code !== 'MANIFEST_RESTORE_REQUIRED') {
      throw error;
    }
    if (!remote.latest.versionId || !client.downloadManifestVersion) {
      throw new Error('This DNAForge version cannot restore manifest-backed projects.');
    }
    return signal === undefined
      ? await client.downloadManifestVersion(remote.workspaceId, remote.latest.versionId)
      : await client.downloadManifestVersion(remote.workspaceId, remote.latest.versionId, signal);
  }
}

export async function assertScientificReceivingAuthorization(
  client: WorkspaceSyncProjectsClient | undefined,
  accountId: string | undefined,
  remote: DesktopSyncWorkspaceSummaryResponse,
  detail: DesktopSyncManifestVersionResponse
): Promise<void> {
  if (
    !accountId ||
    !client?.supportsScientificHistory ||
    !client.assertAccount ||
    !client.downloadManifestVersion ||
    !client.downloadScientificHistoryBlob
  )
    throw invalidDesktopSyncResponse(
      'Scientific receiving requires complete account-fenced history transport.'
    );
  await client.assertAccount(accountId);
  const listed = (await client.listWorkspaces()).find(
    (workspace) => workspace.workspaceId === remote.workspaceId
  );
  const previousAccess = remoteAccess(remote),
    currentAccess = listed ? remoteAccess(listed) : null;
  if (
    !listed ||
    JSON.stringify(listed.owner) !== JSON.stringify(remote.owner) ||
    currentAccess?.role !== previousAccess.role ||
    currentAccess.source !== previousAccess.source ||
    (currentAccess.orgId ?? null) !== (previousAccess.orgId ?? null)
  )
    throw invalidDesktopSyncResponse(
      'Scientific project access or ownership changed before acceptance.'
    );
  const fresh = scientificManifestDetail(
    await client.downloadManifestVersion(remote.workspaceId, detail.version.id)
  );
  if (!fresh || JSON.stringify(fresh) !== JSON.stringify(detail))
    throw invalidDesktopSyncResponse('Scientific version authority changed before acceptance.');
  await client.assertAccount(accountId);
}

export async function downloadScientificReceivingHistory(
  client: WorkspaceSyncProjectsClient | undefined,
  accountId: string | undefined,
  remote: DesktopSyncWorkspaceSummaryResponse,
  detail: DesktopSyncManifestVersionResponse
) {
  if (
    !accountId ||
    !client?.supportsScientificHistory ||
    !client.assertAccount ||
    !client.downloadScientificHistoryBlob ||
    !detail.scientificHistory ||
    !detail.scientificBlobRefs
  )
    throw invalidDesktopSyncResponse(
      'Scientific receiving requires complete account-fenced history transport.'
    );
  await client.assertAccount(accountId);
  return downloadScientificWorkspaceCloudHistory({
    descriptor: detail.scientificHistory,
    blobs: detail.scientificBlobRefs,
    beforeBlob: () => client.assertAccount!(accountId),
    downloadBlob: (blob, signal) =>
      client.downloadScientificHistoryBlob!(
        remote.workspaceId,
        detail.version.id,
        blob,
        signal,
        accountId
      ),
  });
}

export async function materializeDesktopSyncVersionBundle(input: {
  remote: DesktopSyncWorkspaceSummaryResponse;
  latest: DesktopSyncMaterializableVersion;
  downloadManifestFile?: WorkspaceSyncProjectsClient['downloadManifestFile'];
  acceptedLocalReplica?: { repoPath: string; paths: ReadonlySet<string> };
}): Promise<WorkspaceSyncBundle> {
  if ('bundle' in input.latest) {
    return assertValidDesktopSyncLatestBundle(input.latest);
  }
  if (!input.downloadManifestFile) {
    throw new Error('This DNAForge version cannot download manifest-backed project files.');
  }

  const localReplica = input.acceptedLocalReplica
    ? {
        root: await realpath(input.acceptedLocalReplica.repoPath),
        paths: new Set(validateWorkspaceSyncReplicaPaths([...input.acceptedLocalReplica.paths])),
      }
    : undefined;
  return materializeManifestBlobBundle({
    detail: input.latest,
    workspace: { id: input.remote.workspaceId, name: input.remote.displayName },
    scientificHistory: scientificManifestDetail(input.latest)?.scientificHistory,
    downloadFile: (file) =>
      input.downloadManifestFile!(input.remote.workspaceId, input.latest.version.id, file),
    reuseAcceptedFile: localReplica
      ? async (file) => {
          if (!localReplica.paths.has(file.path)) return false;
          try {
            const path = await resolvePathWithVerifiedParent(
              localReplica.root,
              join(localReplica.root, file.path),
              false
            );
            const before = await lstat(path);
            if (!before.isFile() || before.isSymbolicLink()) {
              throw new Error('Synced project accepted file is not a regular file.');
            }
            if (before.size !== file.sizeBytes) return false;
            const captured = await captureWorkspaceSyncBlob(path, {
              maxBytes: file.sizeBytes,
              expectedIdentity: before,
            });
            return captured.sha256 === file.contentSha256 && captured.sizeBytes === file.sizeBytes;
          } catch (error) {
            if (isNodeError(error) && error.code === 'ENOENT') return false;
            throw error;
          }
        }
      : undefined,
  });
}

export function createWorkspaceSyncProjectsClient(
  client: DesktopSyncClient = createDesktopSyncClient()
): WorkspaceSyncProjectsClient {
  const downloadManifestDetail = async (
    workspaceId: string,
    versionId: string | null,
    signal?: AbortSignal,
    accountId?: string
  ): Promise<DesktopSyncManifestVersionResponse> => {
    const base = `/api/desktop-sync/workspaces/${encodeURIComponent(workspaceId)}`;
    const response = await client.requestJson<unknown>(
      versionId
        ? `${base}/versions/${encodeURIComponent(versionId)}/manifest`
        : `${base}/latest/manifest`,
      {
        method: 'GET',
        signal,
        expectedAccountId: accountId,
        maxResponseBytes: DESKTOP_SYNC_MANIFEST_JSON_MAX_BYTES,
      }
    );
    const returnedId =
      isRecord(response) && isRecord(response.version) && typeof response.version.id === 'string'
        ? response.version.id
        : '';
    const detail = parseDesktopSyncManifestVersionResponse(
      response,
      workspaceId,
      versionId ?? returnedId
    );
    if (accountId) await client.assertAccount?.(accountId);
    return detail;
  };
  const downloadManifestBundle = async (
    workspaceId: string,
    versionId: string | null,
    signal?: AbortSignal
  ): Promise<DesktopSyncLatestVersionResponse> => {
    const accountId = await client.getAccountId?.();
    const base = `/api/desktop-sync/workspaces/${encodeURIComponent(workspaceId)}`;
    const detail = await downloadManifestDetail(workspaceId, versionId, signal, accountId);
    if (detail.scientificHistory)
      throw invalidDesktopSyncResponse(
        'Scientific history cannot be converted to a file-only cloud bundle.'
      );
    const bundle = await materializeManifestBlobBundle({
      detail,
      workspace: { id: workspaceId, name: 'Synced project' },
      signal,
      beforeFile: async () => {
        if (accountId) await client.assertAccount?.(accountId);
      },
      downloadFile: (file) =>
        client.requestStream(
          `${base}/versions/${encodeURIComponent(detail.version.id)}/files?path=${encodeURIComponent(file.path)}`,
          { method: 'GET', signal, expectedAccountId: accountId, timeoutMs: 30 * 60_000 }
        ),
    });
    if (accountId) await client.assertAccount?.(accountId);
    const latest = { workspaceId, version: detail.version, bundle };
    assertValidDesktopSyncLatestBundle(latest);
    markDesktopSyncLatestBundleValidated(latest);
    return latest;
  };
  return {
    supportsScientificHistory: true,
    assertAccount: async (accountId) => {
      if (!client.assertAccount)
        throw invalidDesktopSyncResponse('Scientific transfer requires an account-fenced client.');
      await client.assertAccount(accountId);
    },
    readStoragePolicy: (remoteWorkspaceId, expectedAccountId) =>
      readWorkspaceSyncStoragePolicy(client, remoteWorkspaceId, expectedAccountId),
    readVersionPaths: async (remoteWorkspaceId, versionId, signal) => {
      const accountId = await client.getAccountId?.();
      const base = `/api/desktop-sync/workspaces/${encodeURIComponent(remoteWorkspaceId)}/versions/${encodeURIComponent(versionId)}`;
      let latest: DesktopSyncLatestVersionResponse;
      try {
        latest = await client.requestJson<DesktopSyncLatestVersionResponse>(base, {
          method: 'GET',
          signal,
          expectedAccountId: accountId,
          maxResponseBytes: MAX_DESKTOP_SYNC_LATEST_RESPONSE_BYTES,
          parseResponse: (bytes) =>
            parseAndValidateDesktopSyncLatestInDedicatedWorker(bytes, { signal }),
        });
      } catch (error) {
        if (
          !(error instanceof DesktopSyncClientError) ||
          error.code !== 'MANIFEST_RESTORE_REQUIRED'
        )
          throw error;
        const response = await client.requestJson<unknown>(`${base}/manifest`, {
          method: 'GET',
          signal,
          expectedAccountId: accountId,
        });
        const detail = parseDesktopSyncManifestVersionResponse(
          response,
          remoteWorkspaceId,
          versionId
        );
        return validateWorkspaceSyncReplicaPaths(detail.manifest.files.map((file) => file.path));
      }
      if (latest.workspaceId !== remoteWorkspaceId || latest.version.id !== versionId) {
        throw invalidDesktopSyncResponse('The accepted sync version does not match this project.');
      }
      const bundle = assertValidDesktopSyncLatestBundle(latest);
      const stagingRoot = await mkdtemp(join(tmpdir(), 'dnaforge-sync-base-paths-'));
      try {
        await materializeWorkspaceSyncBundleFiles(stagingRoot, bundle);
        const conversion = await convertTreeToPlasmidPackages(stagingRoot, { collectRequiredGitFiles: false });
        if (conversion.failures.length)
          throw invalidDesktopSyncResponse('The accepted sync version cannot be classified.');
        return validateWorkspaceSyncReplicaPaths([
          ...bundle.files.map((file) => file.relativePath),
          ...conversion.mutatedGitFiles,
        ]);
      } finally {
        await rm(stagingRoot, { recursive: true, force: true });
      }
    },
    listWorkspaces: async (signal) => {
      const accountId = await client.getAccountId?.();
      const workspaces: DesktopSyncWorkspaceSummaryResponse[] = [];
      const seen = new Set<string>();
      let after: string | null = null;

      for (let page = 0; page < 500; page++) {
        const query = new URLSearchParams({ format: 'paged-v1', limit: '200' });
        if (after) query.set('after', after);
        const response = await client.requestJson<unknown>(
          `/api/desktop-sync/workspaces?${query.toString()}`,
          { method: 'GET', signal, expectedAccountId: accountId, maxResponseBytes: 2 * 1024 * 1024 }
        );
        if (!isWorkspaceListResponse(response))
          throw invalidDesktopSyncResponse('Desktop sync returned an invalid workspace list.');
        const envelope = response as Record<string, unknown> & typeof response;
        if (envelope.format === undefined) {
          if (after || response.workspaces.length >= 1000)
            throw invalidDesktopSyncResponse(
              'Update the cloud service to load the complete project list.'
            );
          if (accountId) await client.assertAccount?.(accountId);
          return response.workspaces;
        }
        const rows = response.workspaces;
        if (
          envelope.format !== 'paged-v1' ||
          rows.length > 200 ||
          typeof envelope.hasMore !== 'boolean' ||
          (envelope.hasMore
            ? rows.length === 0 || envelope.nextCursor !== rows.at(-1)?.workspaceId
            : envelope.nextCursor !== null)
        )
          throw invalidDesktopSyncResponse('Desktop sync returned an invalid project page.');
        let previous = after;
        for (const row of rows) {
          const id = row.workspaceId.toLowerCase();
          if (seen.has(id) || (previous && id <= previous))
            throw invalidDesktopSyncResponse('Desktop sync repeated or reordered a project page.');
          seen.add(id);
          previous = id;
          workspaces.push(row);
        }
        if (!envelope.hasMore) {
          if (accountId) await client.assertAccount?.(accountId);
          return workspaces;
        }
        after = (envelope.nextCursor as string).toLowerCase();
      }
      throw invalidDesktopSyncResponse(
        'The cloud project list exceeds the supported directory boundary.'
      );
    },
    downloadLatestForRestore: async (remoteWorkspaceId, signal) => {
      const accountId = await client.getAccountId?.();
      try {
        const latest = await client.requestJson<DesktopSyncLatestVersionResponse>(
          `/api/desktop-sync/workspaces/${encodeURIComponent(remoteWorkspaceId)}/latest`,
          {
            method: 'GET',
            signal,
            expectedAccountId: accountId,
            maxResponseBytes: MAX_DESKTOP_SYNC_LATEST_RESPONSE_BYTES,
            parseResponse: (bytes) =>
              parseAndValidateDesktopSyncLatestInDedicatedWorker(bytes, { signal }),
          }
        );
        if (accountId) await client.assertAccount?.(accountId);
        markDesktopSyncLatestBundleValidated(latest);
        return latest;
      } catch (error) {
        if (
          !(error instanceof DesktopSyncClientError) ||
          error.code !== 'MANIFEST_RESTORE_REQUIRED'
        )
          throw error;
        return downloadManifestDetail(remoteWorkspaceId, null, signal, accountId);
      }
    },
    downloadLatest: async (remoteWorkspaceId, signal) => {
      try {
        const latest = await client.requestJson<DesktopSyncLatestVersionResponse>(
          `/api/desktop-sync/workspaces/${encodeURIComponent(remoteWorkspaceId)}/latest`,
          {
            method: 'GET',
            signal,
            maxResponseBytes: MAX_DESKTOP_SYNC_LATEST_RESPONSE_BYTES,
            parseResponse: (bytes) =>
              parseAndValidateDesktopSyncLatestInDedicatedWorker(bytes, { signal }),
          }
        );
        markDesktopSyncLatestBundleValidated(latest);
        return latest;
      } catch (error) {
        if (
          !(error instanceof DesktopSyncClientError) ||
          error.code !== 'MANIFEST_RESTORE_REQUIRED'
        )
          throw error;
        return downloadManifestBundle(remoteWorkspaceId, null, signal);
      }
    },
    downloadVersion: async (remoteWorkspaceId, versionId, signal) => {
      try {
        const version = await client.requestJson<DesktopSyncLatestVersionResponse>(
          `/api/desktop-sync/workspaces/${encodeURIComponent(remoteWorkspaceId)}/versions/${encodeURIComponent(versionId)}`,
          {
            method: 'GET',
            signal,
            maxResponseBytes: MAX_DESKTOP_SYNC_LATEST_RESPONSE_BYTES,
            parseResponse: (bytes) =>
              parseAndValidateDesktopSyncLatestInDedicatedWorker(bytes, { signal }),
          }
        );
        markDesktopSyncLatestBundleValidated(version);
        return version;
      } catch (error) {
        if (
          !(error instanceof DesktopSyncClientError) ||
          error.code !== 'MANIFEST_RESTORE_REQUIRED'
        )
          throw error;
        return downloadManifestBundle(remoteWorkspaceId, versionId, signal);
      }
    },
    downloadManifestVersion: async (remoteWorkspaceId, versionId, signal) => {
      const accountId = await client.getAccountId?.();
      return downloadManifestDetail(remoteWorkspaceId, versionId, signal, accountId);
    },
    downloadManifestFile: (remoteWorkspaceId, versionId, file, signal, expectedAccountId) =>
      client.requestStream(
        `/api/desktop-sync/workspaces/${encodeURIComponent(remoteWorkspaceId)}` +
          `/versions/${encodeURIComponent(versionId)}/files?path=${encodeURIComponent(file.path)}`,
        {
          method: 'GET',
          signal,
          timeoutMs: 10 * 60 * 1000,
          expectedAccountId,
        }
      ),
    downloadScientificHistoryBlob: async (
      remoteWorkspaceId,
      versionId,
      blob,
      signal,
      expectedAccountId
    ) => {
      const accountId = expectedAccountId ?? (await client.getAccountId?.());
      const response = await client.requestStream(
        `/api/desktop-sync/workspaces/${encodeURIComponent(remoteWorkspaceId)}` +
          `/versions/${encodeURIComponent(versionId)}/scientific-blobs/${encodeURIComponent(blob.hash.slice('sha256:'.length))}`,
        { method: 'GET', signal, expectedAccountId: accountId, timeoutMs: 30 * 60_000 }
      );
      if (accountId) await client.assertAccount?.(accountId);
      return response;
    },
  };
}
