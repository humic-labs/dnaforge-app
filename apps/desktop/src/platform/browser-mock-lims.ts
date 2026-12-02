import { persistedSchemaEntityTypeLabel } from '@waypoint/scientific-artifacts/shared/entity-types';
import {
  LIMS_BUILTIN_ENTITY_SCHEMAS,
  LIMS_ENTITY_KINDS,
  type DnaSequenceRef,
  type LimsEntity,
  type LimsQueryRegistrySummariesInput,
  type LimsRegisterEntityInput,
  type LimsRegistrySummary,
  type LimsRegistrySummaryPage,
} from '../shared/lims';
import { LIMS_ENTITY_QUERY_HARD_MAX, compareRegistrySummaries } from '../shared/lims-registry';
import type { ProjectableEntitySchemaRevisionSnapshot } from '../shared/entity-schema';
import { resolveEntityRecordFieldValues } from '../shared/entity-record';
import { createRegistryQuery } from '../shared/registry-query';
import type { PlatformBridge } from './types';
import { createUnavailablePort, unavailableAsync } from './unavailable-bridge';

const mockLimsEntities: LimsEntity[] = [];

export function resetBrowserMockLimsState(): void {
  mockLimsEntities.length = 0;
}

function buildMockEntity(input: LimsRegisterEntityInput): LimsEntity {
  const now = Date.now();
  return {
    id: input.id ?? crypto.randomUUID(),
    kind: input.kind,
    schemaId: null,
    schemaRevisionId: input.schemaRevisionId ?? `schema-entity-${input.kind}-v1`,
    name: input.name,
    registryId: null,
    fields: input.fields,
    registrationStatus: input.registrationStatus ?? 'registered',
    domainStatus: input.domainStatus ?? null,
    workspaceId: input.workspaceId ?? null,
    actor: input.actor ?? 'local-user',
    eventSeq: mockLimsEntities.length + 1,
    tombstone: false,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
  };
}

function buildSchemaSnapshot(entity: LimsEntity): ProjectableEntitySchemaRevisionSnapshot {
  const builtin = LIMS_BUILTIN_ENTITY_SCHEMAS.find((schema) => schema.name === entity.kind);
  return {
    schemaId: entity.schemaId ?? `schema-entity-${entity.kind}`,
    schemaRevisionId: entity.schemaRevisionId,
    baseKind: entity.kind,
    name: entity.kind,
    displayName: builtin?.displayName ?? entity.kind,
    description: builtin?.description ?? null,
    version: 1,
    builtin: Boolean(builtin),
    fields: [...(builtin?.fields ?? [])],
  };
}

function buildRegistrySummary(entity: LimsEntity): LimsRegistrySummary {
  const sequence = entity.fields.sequence as DnaSequenceRef | undefined;
  const schemaSnapshot = buildSchemaSnapshot(entity);
  return {
    id: entity.id,
    kind: entity.kind,
    schemaSnapshot,
    fieldValues: resolveEntityRecordFieldValues(schemaSnapshot, entity.fields, {
      length:
        sequence?.mode === 'file' || sequence?.mode === 'inline' ? sequence.length : undefined,
      topology:
        sequence?.mode === 'file' || sequence?.mode === 'inline' ? sequence.topology : undefined,
    }),
    schemaDisplayName: persistedSchemaEntityTypeLabel(schemaSnapshot),
    name: entity.name,
    registryId: entity.registryId ?? null,
    registrationStatus: entity.registrationStatus,
    domainStatus: entity.domainStatus,
    representation: {
      kind: 'none',
      label: 'Metadata record',
      canOpen: false,
    },
    summary: `${entity.kind} record`,
    linkSummary: {
      outgoingCount: 0,
      incomingCount: 0,
      notable: [],
    },
    searchableText: [entity.id, entity.kind, entity.name, entity.registrationStatus]
      .filter(Boolean)
      .join(' '),
    updatedAt: entity.updatedAt,
    archived: Boolean(entity.tombstone),
  };
}

export function createBrowserMockLimsBridge(
  listWorkspaces: () => Promise<Array<{ id: number; name: string }>>
): PlatformBridge['lims'] {
  return createUnavailablePort<PlatformBridge['lims']>(
    'LIMS operations require the DNAForge desktop runtime.',
    {
      readCommittedPrimerSource: async () => null,
      readPrimerArtifactRevisionState: async () => ({ state: 'not_enrolled' }),
      reviewClassification: async () => ({ status: 'unavailable', reason: 'desktop_required' }),
      ensureSeeded: async () => {},
      registerEntity: async (input) => {
        const entity = buildMockEntity(input);
        mockLimsEntities.push(entity);
        return entity;
      },
      repairEntityProjectionFromAudit: async (entityId) =>
        mockLimsEntities.some((entity) => entity.id === entityId),
      upgradeLegacyEntityArtifact: async () => ({ published: false }),
      updateEntity: async (input) => {
        const entity = mockLimsEntities.find((row) => row.id === input.id);
        if (!entity) throw new Error(`LIMS entity not found: ${input.id}`);
        if (input.name !== undefined) entity.name = input.name;
        if (input.fields) {
          entity.fields = input.replaceFields
            ? input.fields
            : { ...entity.fields, ...input.fields };
        }
        if (input.projectionSchema) {
          entity.kind = input.projectionSchema.kind;
          entity.schemaId = input.projectionSchema.schemaSnapshot.schemaId;
          entity.schemaRevisionId = input.projectionSchema.schemaRevisionId;
        }
        if (input.registrationStatus) entity.registrationStatus = input.registrationStatus;
        if (input.domainStatus !== undefined) entity.domainStatus = input.domainStatus;
        if (input.workspaceId !== undefined) entity.workspaceId = input.workspaceId;
        entity.updatedAt = Date.now();
        return entity;
      },
      archiveEntity: async (input) => {
        const entity = mockLimsEntities.find((row) => row.id === input.id);
        if (!entity) throw new Error(`LIMS entity not found: ${input.id}`);
        entity.tombstone = true;
        entity.updatedAt = Date.now();
        return entity;
      },
      restoreEntity: async (input) => {
        const entity = mockLimsEntities.find((row) => row.id === input.id);
        if (!entity) throw new Error(`LIMS entity not found: ${input.id}`);
        entity.tombstone = false;
        entity.updatedAt = Date.now();
        return entity;
      },
      queryEntities: async (input = {}) => {
        const rows = mockLimsEntities.filter((entity) => {
          if (!input.includeArchived && entity.tombstone) return false;
          if (input.id && entity.id !== input.id) return false;
          if (input.kind && entity.kind !== input.kind) return false;
          if (input.registrationStatus && entity.registrationStatus !== input.registrationStatus) {
            return false;
          }
          if (
            input.nameLike &&
            !entity.name.toLowerCase().includes(input.nameLike.trim().toLowerCase())
          ) {
            return false;
          }
          if (input.fieldEquals) {
            for (const [key, value] of Object.entries(input.fieldEquals)) {
              if (entity.fields[key] !== value) return false;
            }
          }
          return true;
        });
        const limit = Math.min(Math.max(input.limit ?? 100, 1), LIMS_ENTITY_QUERY_HARD_MAX);
        return rows.slice(0, limit);
      },
      countEntitiesByKind: async () => {
        const counts = new Map<string, number>(LIMS_ENTITY_KINDS.map((kind) => [kind, 0]));
        for (const entity of mockLimsEntities) {
          if (!entity.tombstone) {
            counts.set(entity.kind, (counts.get(entity.kind) ?? 0) + 1);
          }
        }
        return Object.fromEntries(counts);
      },
      queryRegistrySummaries: async (
        input: LimsQueryRegistrySummariesInput = {}
      ): Promise<LimsRegistrySummaryPage> => {
        const limit = Math.min(Math.max(input.limit ?? 100, 1), 500);
        const offset = Math.max(input.offset ?? 0, 0);
        const search = input.search?.trim().toLowerCase();
        const candidates = mockLimsEntities.filter(
          (entity) => input.includeArchived || !entity.tombstone
        );
        const summaries = candidates
          .map(buildRegistrySummary)
          .filter((summary) => {
            if (input.kind && summary.kind !== input.kind) return false;
            if (search && !summary.searchableText.toLowerCase().includes(search)) return false;
            return true;
          })
          .sort((a, b) => compareRegistrySummaries(a, b, input.sort ?? 'updated_desc'));
        const projects = await listWorkspaces();
        const projectCounts = new Map<number, number>();
        for (const entity of candidates) {
          if (entity.workspaceId !== null) {
            projectCounts.set(entity.workspaceId, (projectCounts.get(entity.workspaceId) ?? 0) + 1);
          }
        }
        return {
          summaries: summaries.slice(offset, offset + limit),
          availableKinds: createRegistryQuery(input)(candidates).availableKinds,
          totalCount: summaries.length,
          limit,
          offset,
          availableProjects: projects
            .filter((project) => projectCounts.has(project.id))
            .map((project) => ({
              workspaceId: project.id,
              name: project.name,
              count: projectCounts.get(project.id) ?? 0,
            }))
            .sort((a, b) => a.name.localeCompare(b.name) || a.workspaceId - b.workspaceId),
        };
      },
      getIdSchemes: async () => [],
      listSchemas: async () => [],
      linkEntities: unavailableAsync(
        'LIMS operations require the DNAForge desktop runtime. (linkEntities)'
      ),
      replaceOutgoingRelationships: unavailableAsync(
        'LIMS operations require the DNAForge desktop runtime. (replaceOutgoingRelationships)'
      ),
      resetRegistry: async () => {
        resetBrowserMockLimsState();
        return { cleared: true, entityCount: 0 };
      },
    }
  );
}
