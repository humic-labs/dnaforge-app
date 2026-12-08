import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { BenchlingRegistryProjectionDocumentV2 } from './registry-projection';
import { BENCHLING_REGISTRY_PROJECTION_DIRECTORY } from './registry-projection-store';

const examples = {
  atomic: {
    converterVersion: 'atomic-test-v1',
    sourceSchemaId: 'schema-atomic',
    schemaSlug: 'atomic_sample',
    displayName: 'Atomic sample',
    sourceFieldId: 'field-atomic-description',
    sourceObjectId: 'registry-record-atomic',
    registryId: 'REG-ATOMIC',
    recordName: 'Atomic record',
    description: 'Atomic unlock fixture',
  },
  native: {
    converterVersion: 'test-v1',
    sourceSchemaId: 'schema-sample',
    schemaSlug: 'sample',
    displayName: 'Sample',
    sourceFieldId: 'field-description',
    sourceObjectId: 'registry-record-1',
    registryId: 'REG-42',
    recordName: 'Native record',
    description: 'Captured from Benchling',
  },
};

function hash(...parts: string[]): string {
  return createHash('sha256').update(parts.join('\0')).digest('hex');
}

export async function writeRegistryProjectionFixture(
  workspacePath: string,
  workspaceId: string,
  example: keyof typeof examples
) {
  const {
    converterVersion,
    sourceSchemaId,
    schemaSlug,
    displayName,
    sourceFieldId,
    sourceObjectId,
    registryId,
    recordName,
    description,
  } = examples[example];
  const organizationId = 'wrk_example';
  const capturedAt = '2026-07-17T00:09:00.000Z';
  const sourceRevisionId = `${sourceSchemaId}:r1`;
  const schemaHash = hash(workspaceId, organizationId, sourceSchemaId, sourceRevisionId).slice(
    0,
    24
  );
  const workspaceHash = hash(workspaceId).slice(0, 8);
  const schemaId = `schema-${schemaHash}`;
  const schemaName = `imported_${schemaSlug}_${workspaceHash}_${schemaHash.slice(0, 8)}`;
  const schemaRevisionId = `${schemaId}-v1`;
  const entityId = `entity-${hash(workspaceId, organizationId, sourceObjectId).slice(0, 24)}`;
  const registryNamespace = `${schemaSlug}-${workspaceHash}-${hash(organizationId, sourceSchemaId).slice(0, 8)}`;
  const sourceUrl = `https://example.benchling.com/registry/${registryId}`;
  const document = {
    capturedAt,
    converterId: 'benchling-registry-v1',
    converterVersion,
    destinationWorkspaceId: workspaceId,
    excludedSources: [],
    kind: 'waypoint.benchling-registry-projection',
    organizationId,
    records: [
      {
        desiredRegistryId: registryId,
        destinationEntityId: entityId,
        materialization: {
          links: [],
          registerEntity: {
            createdAt: 1735787045000,
            fields: {
              benchling_primary_registry_id: registryId,
              benchling_source_object_id: sourceObjectId,
              benchling_source_registry_id: registryId,
              benchling_source_url: sourceUrl,
              description,
            },
            id: entityId,
            kind: schemaName,
            name: recordName,
            registrationStatus: 'registered',
            schemaRevisionId,
          },
        },
        provenance: {
          capturedAt,
          createdAt: '2025-01-02T03:04:05.000Z',
          metadata: {},
          modifiedAt: '2026-07-17T09:08:07.000Z',
          sourceType: 'registry_record',
          sourceUrl,
        },
        relationships: [],
        sourceObjectId,
        sourceRegistryId: registryId,
        sourceSchemaId,
        sourceSchemaRevisionId: sourceRevisionId,
        stableSourceId: sourceObjectId,
      },
    ],
    relationshipTypes: [],
    schemas: [
      {
        destinationSchemaId: schemaId,
        destinationSchemaName: schemaName,
        destinationSchemaRevisionId: schemaRevisionId,
        materialization: {
          defineSchema: {
            builtin: false,
            description: null,
            displayName: `${displayName} (Benchling ${sourceRevisionId})`,
            fields: [
              {
                key: 'description',
                label: 'Description',
                type: 'text',
              },
              {
                key: 'benchling_primary_registry_id',
                label: 'Benchling primary registry ID',
                required: true,
                type: 'text',
              },
              {
                key: 'benchling_source_registry_id',
                label: 'Benchling source registry ID',
                required: true,
                type: 'text',
              },
              {
                key: 'benchling_source_object_id',
                label: 'Benchling source object ID',
                required: true,
                type: 'text',
              },
              {
                key: 'benchling_source_url',
                label: 'Benchling source URL',
                required: true,
                type: 'text',
              },
              {
                description:
                  'Immutable captured relationship evidence, including external and source-broken targets.',
                key: 'benchling_relationship_provenance',
                label: 'Benchling relationship provenance',
                type: 'long_text',
              },
            ],
            id: schemaId,
            kind: 'entity',
            name: schemaName,
          },
        },
        preservedRules: {
          fields: [
            {
              fieldKey: 'description',
              rules: {
                automations: [],
                complexValidations: [],
                conditional: [],
              },
              sourceFieldId,
            },
          ],
          schema: {
            automations: [],
            complexValidations: [],
            conditional: [],
          },
        },
        registryNamespace,
        sourceRevisionId,
        sourceRevisionNumber: 1,
        sourceSchemaId,
      },
    ],
    version: 2,
  } satisfies BenchlingRegistryProjectionDocumentV2;
  const contents = `${JSON.stringify(document)}\n`;
  const sha256 = hash(contents);
  const directory = BENCHLING_REGISTRY_PROJECTION_DIRECTORY;
  const relativePath = `${directory}/registry-${sha256}.json`;
  await mkdir(join(workspacePath, directory), { recursive: true });
  await writeFile(join(workspacePath, relativePath), contents);
  return { document, relativePath, sha256 };
}
