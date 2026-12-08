import {
  classifyLimsEntityFieldIssues,
  isLimsFieldType,
  validateLimsEntityFields,
  type LimsEntity,
  type LimsFieldDefinition,
  type LimsRegisterEntityInput,
} from '@waypoint/scientific-artifacts/shared/lims';
import type {
  MigrationRenderValidationItem,
  MigrationRenderValidationRequest,
} from './benchling-migration-render-validation';
import { registryRepresentationForEntity } from './registry-entity-opening';

export function validateNativeCatalogRecord(
  item: Extract<MigrationRenderValidationItem, { catalogRecord: object }>
): void {
  const catalogRecord = item.catalogRecord;
  const fields: LimsFieldDefinition[] = (catalogRecord.schemaSnapshot?.fields ?? []).map(
    (field) => {
      if (!isLimsFieldType(field.type)) {
        throw new Error(`Unsupported catalog field type: ${field.type}`);
      }
      return {
        ...field,
        type: field.type,
        ...(field.enumOptions ? { enumOptions: [...field.enumOptions] } : {}),
      };
    }
  );
  const errors = classifyLimsEntityFieldIssues(
    catalogRecord.kind,
    catalogRecord.fields,
    fields
  ).malformed;
  if (errors.length) {
    throw new Error(`Native catalog fields are invalid: ${errors.join('; ')}`);
  }
  const entity: LimsEntity = {
    id: item.destinationObjectId,
    ...catalogRecord,
    schemaId: null,
    schemaRevisionId: '',
    registryId: null,
    registrationStatus: 'unresolved',
    domainStatus: null,
    workspaceId: null,
    actor: null,
    eventSeq: null,
    tombstone: false,
    createdAt: 0,
    updatedAt: 0,
    archivedAt: null,
  };
  const target = registryRepresentationForEntity(entity).openTarget;
  if (target.kind !== 'record_detail' || target.entityId !== item.destinationObjectId) {
    throw new Error('The native catalog target does not open in the record-detail surface.');
  }
}

export function validateStagedLimsRecord(
  request: MigrationRenderValidationRequest,
  item: MigrationRenderValidationItem,
  text: string
): void {
  const document = parseMigrationJsonRecord(text, 'Registry projection is not JSON.');
  if (
    document.kind !== 'waypoint.benchling-registry-projection' ||
    document.converterId !== 'benchling-registry-v1' ||
    (document.version !== 1 && document.version !== 2)
  ) {
    throw new Error('The staged LIMS registry projection has an unsupported contract.');
  }
  if (document.version === 2 && document.destinationWorkspaceId !== request.workspaceId) {
    throw new Error('The staged LIMS record belongs to another destination project.');
  }
  if (!Array.isArray(document.records) || !Array.isArray(document.schemas)) {
    throw new Error('The staged LIMS projection is missing records or schemas.');
  }
  const matches = document.records
    .map((value) => record(value, 'Staged LIMS record must be an object.'))
    .filter(
      (entry) =>
        entry.sourceObjectId === item.sourceObjectId &&
        entry.destinationEntityId === item.destinationObjectId
    );
  if (matches.length !== 1) {
    throw new Error(
      `The staged LIMS projection contains ${matches.length} matching records; exactly one is required.`
    );
  }
  const projectedRecord = matches[0];
  const schemaMatches = document.schemas
    .map((value) => record(value, 'Staged LIMS schema must be an object.'))
    .filter((schema) => schema.sourceRevisionId === projectedRecord.sourceSchemaRevisionId);
  if (schemaMatches.length !== 1) {
    throw new Error('The staged LIMS record does not resolve to exactly one schema revision.');
  }
  const schemaMaterialization = record(
    schemaMatches[0].materialization,
    'Staged LIMS schema is missing materialization.'
  );
  const defineSchema = record(
    schemaMaterialization.defineSchema,
    'Staged LIMS schema is missing its native definition.'
  );
  if (!Array.isArray(defineSchema.fields)) {
    throw new Error('Staged LIMS schema fields must be an array.');
  }
  const materialization = record(
    projectedRecord.materialization,
    'Staged LIMS record is missing materialization.'
  );
  const registerEntity = record(
    materialization.registerEntity,
    'Staged LIMS record is missing its native registration input.'
  ) as unknown as LimsRegisterEntityInput;
  if (
    typeof registerEntity.kind !== 'string' ||
    typeof registerEntity.name !== 'string' ||
    !registerEntity.name.trim() ||
    !registerEntity.fields ||
    typeof registerEntity.fields !== 'object' ||
    Array.isArray(registerEntity.fields)
  ) {
    throw new Error('Staged LIMS native registration input is incomplete.');
  }
  const fieldErrors = validateLimsEntityFields(
    registerEntity.kind,
    registerEntity.fields,
    defineSchema.fields as LimsFieldDefinition[]
  );
  if (fieldErrors.length > 0) {
    throw new Error(`Staged LIMS fields are invalid: ${fieldErrors.join('; ')}`);
  }

  const entity: LimsEntity = {
    id: item.destinationObjectId,
    kind: registerEntity.kind,
    schemaId:
      typeof defineSchema.id === 'string'
        ? defineSchema.id
        : typeof schemaMatches[0].destinationSchemaId === 'string'
          ? schemaMatches[0].destinationSchemaId
          : null,
    schemaRevisionId:
      typeof registerEntity.schemaRevisionId === 'string'
        ? registerEntity.schemaRevisionId
        : String(schemaMatches[0].destinationSchemaRevisionId ?? ''),
    name: registerEntity.name,
    registryId:
      typeof projectedRecord.desiredRegistryId === 'string'
        ? projectedRecord.desiredRegistryId
        : null,
    fields: registerEntity.fields,
    registrationStatus: registerEntity.registrationStatus ?? 'registered',
    domainStatus: registerEntity.domainStatus ?? null,
    workspaceId: null,
    actor: null,
    eventSeq: null,
    tombstone: false,
    createdAt: 0,
    updatedAt: 0,
    archivedAt: null,
  };
  const target = registryRepresentationForEntity(entity).openTarget;
  if (target.kind === 'missing_entity' || target.entityId !== item.destinationObjectId) {
    throw new Error('The LIMS open-target resolver rejected the staged native record.');
  }
}

export function parseMigrationJsonRecord(text: string, message: string): Record<string, unknown> {
  try {
    return record(JSON.parse(text), message);
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(message);
    throw error;
  }
}

function record(value: unknown, message: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(message);
  return value as Record<string, unknown>;
}
