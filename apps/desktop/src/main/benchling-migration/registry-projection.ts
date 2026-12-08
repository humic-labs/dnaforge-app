import type {
  LimsDefineSchemaInput,
  LimsLinkEntitiesInput,
  LimsRecordRelationshipValue,
  LimsRegisterEntityInput,
} from '@waypoint/scientific-artifacts/shared/lims';

export const BENCHLING_REGISTRY_LEGACY_PROJECTION_VERSION = 1 as const;
export const BENCHLING_REGISTRY_PROJECTION_VERSION = 2 as const;
export const BENCHLING_REGISTRY_CONVERTER_ID = 'benchling-registry-v1' as const;

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

export type BenchlingPreservedRules = {
  conditional: readonly JsonValue[];
  automations: readonly JsonValue[];
  complexValidations: readonly JsonValue[];
};

type RegistryRelationshipBase = {
  fieldKey: string;
  sourceRelationshipId: string;
  sourceTargetId: string;
  relationType: string;
  label: string;
};

export type BenchlingRegistryRelationshipSource =
  | (RegistryRelationshipBase & {
      classification: 'exact';
      destinationEntityId: string;
    })
  | (RegistryRelationshipBase & {
      classification: 'source_broken';
    })
  | (RegistryRelationshipBase & {
      classification: 'external';
      targetUrl: string;
    });

export type RegistryRuleProvenance = {
  schema: BenchlingPreservedRules;
  fields: Array<{
    sourceFieldId: string;
    fieldKey: string;
    rules: BenchlingPreservedRules;
  }>;
};

export type RegistrySchemaProjection = {
  sourceSchemaId: string;
  sourceRevisionId: string;
  sourceRevisionNumber: number | string | null;
  destinationSchemaId: string;
  destinationSchemaRevisionId: string;
  destinationSchemaName: string;
  registryNamespace: string;
  materialization: {
    defineSchema: LimsDefineSchemaInput;
  };
  preservedRules: RegistryRuleProvenance;
};

export type RegistryRelationshipProjection = BenchlingRegistryRelationshipSource & {
  nativeFieldValue: LimsRecordRelationshipValue | null;
  linkInput: LimsLinkEntitiesInput | null;
};

export type RegistryRecordProjection = {
  sourceObjectId: string;
  stableSourceId: string;
  sourceSchemaId: string;
  sourceSchemaRevisionId: string;
  sourceRegistryId: string;
  destinationEntityId: string;
  desiredRegistryId: string;
  materialization: {
    registerEntity: LimsRegisterEntityInput;
    links: LimsLinkEntitiesInput[];
  };
  relationships: RegistryRelationshipProjection[];
  provenance: {
    sourceUrl: string;
    sourceType: string;
    createdAt: string | null;
    modifiedAt: string | null;
    capturedAt: string;
    metadata: JsonValue;
  };
};

export type RegistryRelationshipTypeProjection = {
  relationType: string;
  materialization: {
    defineSchema: LimsDefineSchemaInput;
  };
};

type BenchlingRegistryProjectionDocumentBody = {
  kind: 'waypoint.benchling-registry-projection';
  converterId: typeof BENCHLING_REGISTRY_CONVERTER_ID;
  converterVersion: string;
  organizationId: string;
  capturedAt: string;
  schemas: RegistrySchemaProjection[];
  relationshipTypes: RegistryRelationshipTypeProjection[];
  records: RegistryRecordProjection[];
  excludedSources: Array<{
    sourceObjectId: string;
    stableSourceId: string;
    reason: 'unregistered_sequence';
  }>;
};

export type BenchlingRegistryProjectionDocumentV1 = BenchlingRegistryProjectionDocumentBody & {
  version: typeof BENCHLING_REGISTRY_LEGACY_PROJECTION_VERSION;
};

export type BenchlingRegistryProjectionDocumentV2 = BenchlingRegistryProjectionDocumentBody & {
  version: typeof BENCHLING_REGISTRY_PROJECTION_VERSION;
  destinationWorkspaceId: string;
};

export type BenchlingRegistryProjectionDocument =
  | BenchlingRegistryProjectionDocumentV1
  | BenchlingRegistryProjectionDocumentV2;

export function parseBenchlingRegistryProjectionDocument(
  value: unknown
): BenchlingRegistryProjectionDocument {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Benchling registry projection must be an object.');
  }
  const document = value as Record<string, unknown>;
  if (document.kind !== 'waypoint.benchling-registry-projection') {
    throw new Error('Unsupported Benchling registry projection kind.');
  }
  if (document.converterId !== BENCHLING_REGISTRY_CONVERTER_ID) {
    throw new Error('Unsupported Benchling registry projection converter.');
  }
  if (
    document.version !== BENCHLING_REGISTRY_LEGACY_PROJECTION_VERSION &&
    document.version !== BENCHLING_REGISTRY_PROJECTION_VERSION
  ) {
    throw new Error('Unsupported Benchling registry projection version.');
  }
  requiredText(document.organizationId, 'organization ID');
  requiredText(document.converterVersion, 'converter version');
  requireIsoTimestamp(requiredText(document.capturedAt, 'capture time'), 'capture time');
  for (const key of ['schemas', 'relationshipTypes', 'records', 'excludedSources'] as const) {
    if (!Array.isArray(document[key])) {
      throw new Error(`Benchling registry projection ${key} must be an array.`);
    }
  }
  const body: BenchlingRegistryProjectionDocumentBody = {
    kind: 'waypoint.benchling-registry-projection',
    converterId: BENCHLING_REGISTRY_CONVERTER_ID,
    converterVersion: requiredText(document.converterVersion, 'converter version'),
    organizationId: requiredText(document.organizationId, 'organization ID'),
    capturedAt: requireIsoTimestamp(
      requiredText(document.capturedAt, 'capture time'),
      'capture time'
    ),
    schemas: document.schemas as RegistrySchemaProjection[],
    relationshipTypes: document.relationshipTypes as RegistryRelationshipTypeProjection[],
    records: document.records as RegistryRecordProjection[],
    excludedSources:
      document.excludedSources as BenchlingRegistryProjectionDocumentBody['excludedSources'],
  };
  if (document.version === BENCHLING_REGISTRY_PROJECTION_VERSION) {
    return {
      ...body,
      version: BENCHLING_REGISTRY_PROJECTION_VERSION,
      destinationWorkspaceId: requiredText(
        document.destinationWorkspaceId,
        'destination workspace ID'
      ),
    };
  }
  return { ...body, version: BENCHLING_REGISTRY_LEGACY_PROJECTION_VERSION };
}

function requiredText(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${label} is required.`);
  return value.trim();
}

function requireIsoTimestamp(value: string, label: string): string {
  const text = requiredText(value, label);
  if (!Number.isFinite(Date.parse(text))) throw new Error(`${label} must be a valid timestamp.`);
  return text;
}
