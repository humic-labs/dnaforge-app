import { createHash } from 'node:crypto';
import { isUnknownRecord } from '../shared/unknown-record';
import {
  parseSequencePackageDocument,
  sequencePackageRootForMetaPath,
} from '../db/sequence-package';
import { createDesktopSyncClient, type DesktopSyncClient } from './desktop-sync-client';
import { savedProjectHistory } from './org-registry-saved-history';
import {
  assertOrganizationSavedSequenceSnapshot,
  savedSequenceRequiredFiles,
  savedSequenceUnavailable,
  type OrganizationSavedSequenceSnapshot,
  type SavedSequenceReview,
} from './org-registry-saved-sequence-snapshot-contract';

const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

export async function readOrganizationSavedSequenceSnapshot(
  review: SavedSequenceReview,
  suppliedClient: DesktopSyncClient = createDesktopSyncClient()
): Promise<OrganizationSavedSequenceSnapshot> {
  const canonical = review.canonical;
  const fields = canonical.fields;
  const association = isUnknownRecord(fields) ? fields._managedSequenceSnapshot : null;
  if (
    review.binding.authority !== 'sequence_package' ||
    !isUnknownRecord(fields) ||
    fields._managedSequenceProjectionVersion !== 3 ||
    !isUnknownRecord(association) ||
    association.version !== 1 ||
    typeof association.markerSha256 !== 'string' ||
    !/^sha256:[a-f0-9]{64}$/.test(association.markerSha256) ||
    typeof canonical.id !== 'string' ||
    typeof canonical.homeWorkspaceId !== 'string' ||
    typeof canonical.schemaRevisionId !== 'string'
  )
    throw savedSequenceUnavailable();
  const markerSha256 = association.markerSha256.slice(7);
  const accountId = review.scope.accountId;
  const home = canonical.homeWorkspaceId;
  const versions = savedProjectHistory(suppliedClient, accountId, home, {
    accountChanged: 'The saved sequence request changed accounts.',
    manifestChanged: 'The saved project manifest changed.',
    bundleChanged: 'The saved project bundle changed.',
    incompleteFile: 'The saved sequence member download is incomplete.',
    oversizedFile: 'The saved sequence member exceeds its authenticated length.',
  });
  for await (const { version, files } of versions) {
    const read = async (file: (typeof files)[number]) => {
      const { bytes } = await file.read();
      await suppliedClient.assertAccount?.(accountId);
      if (bytes.byteLength !== file.sizeBytes || hash(bytes) !== file.sha256)
        throw new Error('The saved sequence failed its authenticated file digest or length check.');
      return bytes;
    };
    const markers = files.filter(
      (file) => file.sha256 === markerSha256 && sequencePackageRootForMetaPath(file.path)
    );
    if (markers.length > 1)
      throw savedSequenceUnavailable(
        'The saved sequence identity appears in multiple packages in its home version.'
      );
    if (!markers.length) continue;
    const marker = markers[0];
    const markerContent = new TextDecoder('utf-8', { fatal: true }).decode(await read(marker));
    const document = parseSequencePackageDocument(markerContent);
    const root = sequencePackageRootForMetaPath(marker.path)!;
    const required = savedSequenceRequiredFiles(document);
    const selected = [...required].map(([path, digest]) => ({
      path,
      file: files.find((file) => file.path === `${root}/${path}` && file.sha256 === digest),
    }));
    if (selected.some((item) => !item.file)) continue;
    let productContent: string | undefined;
    const members: OrganizationSavedSequenceSnapshot['members'] = [];
    for (const { path, file } of selected) {
      const bytes = await read(file!);
      if (path === document.product.file)
        productContent = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      else
        members.push({
          path,
          contentSha256: file!.sha256,
          contentBase64: Buffer.from(bytes).toString('base64'),
        });
    }
    if (productContent === undefined) throw savedSequenceUnavailable();
    const snapshot: OrganizationSavedSequenceSnapshot = {
      schema: 'dnaforge.organization-saved-sequence.v1',
      accountId,
      orgId: review.scope.orgId,
      entityId: canonical.id,
      homeWorkspaceId: home,
      schemaRevisionId: canonical.schemaRevisionId,
      organizationRevision: canonical.revision,
      projectVersionId: version.id,
      projectVersionSha256: version.contentSha256,
      markerRelativePath: marker.path,
      markerContent,
      markerSha256,
      productContent,
      productSha256: required.get(document.product.file)!,
      members,
    };
    return assertOrganizationSavedSequenceSnapshot(snapshot, review);
  }
  throw savedSequenceUnavailable();
}
