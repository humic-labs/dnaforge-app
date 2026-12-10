import './workspace-sync-test-environment';
import { savedHistoryClient, savedHistoryVersion } from './org-registry-saved-history-fixture';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@sentry/electron/main', () => ({ captureMessage: vi.fn() }));

import {
  buildPrimerArtifact,
  revisePrimerArtifactContent,
  serializePrimerArtifact,
} from '../../shared/primers/primer-artifact';
import { primerArtifactRegistryProjection } from '../../shared/primers/primer-artifact-projection';
import type { OrgRegistryRecordReview } from '../org-registry-record-sync';
import { readOrganizationSavedPrimerSnapshot } from '../org-registry-saved-primer-snapshot';

const ACCOUNT = '10000000-0000-4000-8000-000000000001';
const HOME = '20000000-0000-4000-8000-000000000001';
const ENTITY = '30000000-0000-4000-8000-000000000001';
const ORG = '40000000-0000-4000-8000-000000000001';
const SCHEMA_REV = '50000000-0000-4000-8000-000000000001';
const SCHEMA = '50000000-0000-4000-8000-000000000002';
const PATH = 'primers/saved.primer.json';
const hash = (text: string) => createHash('sha256').update(text).digest('hex');

async function historyFixture(scientific = false) {
  const wanted = await buildPrimerArtifact({
    id: ENTITY,
    catalogNumber: 'P001',
    name: 'Saved primer',
    sequence: 'GTAAAACGACGGCCAGT',
    workspaceRoot: '/fixture',
    artifactPath: `/fixture/${PATH}`,
    source: 'manual',
    notes: 'Retained approved notes',
    now: 1_700_000_000_000,
    inventory: {
      origin: 'manual',
      originDetails: { retained: 'organization inventory' },
      vendor: 'Test vendor',
      orderDate: null,
      scale: null,
      purification: null,
      modifications: null,
      stockLocation: 'Box 1',
      concentration: 8,
    },
  });
  const newer = await revisePrimerArtifactContent(
    wanted,
    {
      name: wanted.name,
      sequence: wanted.sequence.bases,
      notes: 'A newer project version not approved in Registry',
    },
    1_700_000_000_001
  );
  const content = ` \n${serializePrimerArtifact(wanted)}\n`;
  const projection = primerArtifactRegistryProjection(
    wanted,
    {
      mode: 'inline',
      bases: wanted.sequence.bases,
      topology: 'linear',
      length: wanted.sequence.length,
      contentHash: `sha256:${wanted.sequence.contentHash}`,
    },
    hash(serializePrimerArtifact(wanted))
  );

  const review: OrgRegistryRecordReview = {
    sourceRevision: hash('saved-primer-transport-review'),
    scope: { accountId: ACCOUNT, orgId: ORG, accessGeneration: 'primer-history-generation' },
    conflictId: null,
    mutationId: null,
    binding: {
      entityId: ENTITY,
      clientId: 'desktop:primer-history-test',
      workspaceId: 1,
      workspaceUuid: '20000000-0000-4000-8000-000000000002',
      homeWorkspaceId: HOME,
      authority: 'primer_artifact',
      schemaId: SCHEMA,
      schemaRevisionId: SCHEMA_REV,
    },
    localEventSeq: 1,
    local: { id: ENTITY, name: wanted.name, ...projection, archived: false },
    canonical: {
      id: ENTITY,
      kind: wanted.registry.kind,
      name: wanted.name,
      orgId: ORG,
      homeWorkspaceId: HOME,
      schemaId: SCHEMA,
      schemaRevisionId: SCHEMA_REV,
      revision: 4,
      archivedAt: null,
      ...projection,
    },
    base: { provenance: 'receipt', identity: 'primer-history-registration', revision: 4 },
    publications: [],
  };
  const makeVersion = (number: number, text: string) => {
    const manifest = {
      schemaVersion: 1 as const,
      files: [
        {
          path: PATH,
          contentSha256: hash(text),
          sizeBytes: Buffer.byteLength(text),
          contentType: 'application/json',
        },
      ],
    };
    return {
      text,
      ...savedHistoryVersion(HOME, number, manifest, scientific),
      resourceIdentities: [{ path: PATH, resourceId: ENTITY }],
    };
  };
  const older = makeVersion(1, content),
    latest = makeVersion(2, serializePrimerArtifact(newer));
  const transport = savedHistoryClient(
    HOME,
    ACCOUNT,
    ORG,
    older,
    latest,
    (version) => new Response(version.text)
  );
  return {
    wanted,
    content,
    review,
    ...transport,
    older,
    latest,
  };
}

describe('exact organization primer from authenticated home history', () => {
  it('recovers the matching saved version from scientific manifest history', async () => {
    const f = await historyFixture(true);
    const snapshot = await readOrganizationSavedPrimerSnapshot(f.review, f.client);
    expect(snapshot.projectVersionId).toBe(f.older.version.id);
    expect(snapshot.projectVersionSha256).toBe(f.older.version.contentSha256);
  });

  it('finds the complete approved artifact in an older immutable version and pins every request to its account', async () => {
    const f = await historyFixture();
    const result = await readOrganizationSavedPrimerSnapshot(f.review, f.client);
    expect(result).toMatchObject({
      accountId: ACCOUNT,
      orgId: ORG,
      entityId: ENTITY,
      homeWorkspaceId: HOME,
      schemaRevisionId: SCHEMA_REV,
      organizationRevision: 4,
      projectVersionId: f.older.version.id,
      projectVersionSha256: f.older.version.contentSha256,
      relativePath: PATH,
      contentSha256: hash(f.content),
      content: f.content,
    });
    expect(f.requestStream).toHaveBeenCalledTimes(2);
    expect(f.requests.some(({ path }) => path.includes('beforeVersionNumber=2'))).toBe(true);
    for (const { options } of f.requests) expect(options.expectedAccountId).toBe(ACCOUNT);
  });

  it.each(['short', 'long', 'digest'] as const)(
    'rejects %s file bytes instead of accepting a matching Registry row',
    async (failure) => {
      const f = await historyFixture();
      f.requestStream.mockImplementationOnce(
        async () =>
          new Response(
            failure === 'short'
              ? f.latest.text.slice(1)
              : failure === 'long'
                ? f.latest.text + 'x'
                : 'x' + f.latest.text.slice(1)
          )
      );
      await expect(readOrganizationSavedPrimerSnapshot(f.review, f.client)).rejects.toThrow(
        /file length|digest or length/
      );
    }
  );

  it('rechecks the account after streaming before releasing saved bytes to publication', async () => {
    const f = await historyFixture();
    f.requestStream.mockImplementationOnce(async () => {
      f.switchAccount();
      return new Response(f.latest.text);
    });
    await expect(readOrganizationSavedPrimerSnapshot(f.review, f.client)).rejects.toThrow(
      'active account changed'
    );
  });

  it('reports missing complete bytes instead of reconstructing an artifact from projected fields', async () => {
    const f = await historyFixture();
    f.review.canonical.name = 'Registry-only edit without matching saved bytes';
    await expect(readOrganizationSavedPrimerSnapshot(f.review, f.client)).rejects.toMatchObject({
      code: 'SAVED_VERSION_UNAVAILABLE',
    });
  });
});
