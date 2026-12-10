import { createHash } from 'node:crypto';
import { isUnknownRecord } from '../shared/unknown-record';
import { isSafeWorkspaceRelativePath } from '@waypoint/scientific-artifacts/shared/path-boundary';
import { createDesktopSyncClient, type DesktopSyncClient } from './desktop-sync-client';
import type { OrgRegistryRecordReview } from './org-registry-record-sync';
import { savedProjectHistory } from './org-registry-saved-history';
import {
  assertOrganizationSavedPrimerSnapshot,
  matchesOrganizationSavedPrimer,
  type OrganizationSavedPrimerSnapshot,
} from './org-registry-saved-primer-snapshot-contract';

const hash = (content: string | Uint8Array) => createHash('sha256').update(content).digest('hex');

function unavailable(): Error {
  return Object.assign(
    new Error(
      'The complete saved primer for this organization version is not available in its home project history yet. Sync the project that saved it, then review again.'
    ),
    { code: 'SAVED_VERSION_UNAVAILABLE' }
  );
}

export async function readOrganizationSavedPrimerSnapshot(
  review: OrgRegistryRecordReview,
  suppliedClient: DesktopSyncClient = createDesktopSyncClient()
): Promise<OrganizationSavedPrimerSnapshot> {
  if (review.binding.authority !== 'primer_artifact') throw unavailable();
  const canonical = review.canonical;
  const { id: entityId, homeWorkspaceId, schemaRevisionId } = canonical;
  const fields = canonical.fields;
  const artifact = isUnknownRecord(fields) ? fields.artifact : null;
  if (
    typeof entityId !== 'string' ||
    typeof homeWorkspaceId !== 'string' ||
    typeof schemaRevisionId !== 'string' ||
    !isUnknownRecord(artifact) ||
    typeof artifact.relativePath !== 'string' ||
    !isSafeWorkspaceRelativePath(artifact.relativePath) ||
    typeof artifact.contentHash !== 'string' ||
    !/^[a-f0-9]{64}$/.test(artifact.contentHash)
  )
    throw unavailable();
  const relativePath = artifact.relativePath;
  const accountId = review.scope.accountId;
  const versions = savedProjectHistory(suppliedClient, accountId, homeWorkspaceId, {
    path: relativePath,
    accountChanged: 'The saved-version request changed accounts.',
    manifestChanged: 'The saved project version changed while its manifest was read.',
    bundleChanged: 'The saved project version changed while its bundle was read.',
    incompleteFile: 'The saved primer download did not return its complete file.',
    oversizedFile: 'The saved primer exceeds its authenticated file length.',
  });
  const seenHashes = new Set<string>();
  for await (const {
    version,
    files: [file],
  } of versions) {
    if (!file || seenHashes.has(file.sha256)) continue;
    const { bytes: content, received } = await file.read();
    const contentSha256 = file.sha256;
    if (received !== file.sizeBytes || hash(content) !== contentSha256) {
      throw new Error(
        version.representation === 'bundle_v1'
          ? 'The saved primer failed its authenticated bundle digest or length check.'
          : 'The saved primer failed its authenticated file digest or length check.'
      );
    }
    seenHashes.add(contentSha256);
    await suppliedClient.assertAccount?.(accountId);
    const text = new TextDecoder('utf-8', { fatal: true }).decode(content);
    if (!matchesOrganizationSavedPrimer(text, review)) continue;
    const snapshot: OrganizationSavedPrimerSnapshot = {
      schema: 'dnaforge.organization-saved-primer.v1',
      accountId,
      orgId: review.scope.orgId,
      entityId,
      homeWorkspaceId,
      schemaRevisionId,
      organizationRevision: canonical.revision,
      projectVersionId: version.id,
      projectVersionSha256: version.contentSha256,
      relativePath,
      contentSha256,
      content: text,
    };
    assertOrganizationSavedPrimerSnapshot(snapshot, review);
    return snapshot;
  }
  throw unavailable();
}
