import { persistedSchemaEntityTypeLabel } from '@waypoint/scientific-artifacts/shared/entity-types';
import {
  LIMS_BUILTIN_ENTITY_SCHEMAS,
  LIMS_ENTITY_KINDS,
  type DnaSequenceRef,
  type LimsEntity,
  type LimsLink,
  type LimsQueryRegistrySummariesInput,
  type LimsRegisterEntityInput,
  type LimsRegistryLinkedEntitySummary,
  type LimsRegistryPreview,
  type LimsRegistryPreviewInput,
  type LimsRegistrySummary,
  type LimsRegistrySummaryPage,
  type ProteinSequenceRef,
} from '@waypoint/scientific-artifacts/shared/lims';
import {
  LIMS_ENTITY_QUERY_HARD_MAX,
  compareRegistrySummaries,
  registryProjectFacets,
  registrySequenceSummary,
  registryLinkSummary,
  linkedEntitySummary,
} from '../shared/lims-registry';
import type { ProjectableEntitySchemaRevisionSnapshot } from '@waypoint/scientific-artifacts/shared/entity-schema';
import { resolveEntityRecordFieldValues } from '../shared/entity-record';
import { createRegistryQuery } from '../shared/registry-query';
import {
  registryProteinRepresentation,
  registryDetailRepresentation,
  registryFileSequenceMetadata,
} from '../shared/registry-entity-opening';
import type { PlatformBridge } from './types';
import { createUnavailablePort } from './unavailable-bridge';

const mockLimsEntities: LimsEntity[] = [];
const mockLimsLinks: LimsLink[] = [];

export function resetBrowserMockLimsState(): void {
  mockLimsEntities.length = 0;
  mockLimsLinks.length = 0;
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

function buildMockLink(input: {
  id?: string;
  fromEntityId: string;
  toEntityId: string;
  type: LimsLink['type'];
  payload?: Record<string, unknown>;
  workspaceId?: number | null;
  actor?: string | null;
}): LimsLink {
  const now = Date.now();
  return {
    id: input.id ?? crypto.randomUUID(),
    fromEntityId: input.fromEntityId,
    toEntityId: input.toEntityId,
    type: input.type,
    payload: input.payload ?? {},
    workspaceId: input.workspaceId ?? null,
    actor: input.actor ?? 'local-user',
    eventSeq: mockLimsLinks.length + 1,
    tombstone: false,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
  };
}

function requireMockEntity(entityId: string): LimsEntity {
  const entity = mockLimsEntities.find((row) => row.id === entityId && !row.tombstone);
  if (!entity) throw new Error(`LIMS entity not found: ${entityId}`);
  return entity;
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

function buildRegistryRepresentation(
  entity: LimsEntity,
  sequence: DnaSequenceRef | undefined
): LimsRegistrySummary['representation'] {
  if (entity.kind === 'protein') {
    const proteinSequence = entity.fields.sequence as ProteinSequenceRef | undefined;
    if (proteinSequence?.mode === 'inline') {
      return registryProteinRepresentation(entity, proteinSequence);
    }
  }
  if (sequence?.mode === 'file') {
    return {
      kind: 'file_sequence',
      label: sequence.topology === 'circular' ? 'Circular DNA sequence' : 'Linear DNA sequence',
      canOpen: true,
      openTarget: {
        kind: 'sequence_file',
        entityId: entity.id,
        entityKind: entity.kind,
        label: entity.name,
        documentId: sequence.documentId,
        registrationStatus: entity.registrationStatus,
        sequence: registryFileSequenceMetadata(sequence),
        source: typeof entity.fields.source === 'string' ? entity.fields.source : undefined,
      },
    };
  }
  return registryDetailRepresentation(entity, sequence);
}

function buildLinkSummary(entityId: string): LimsRegistrySummary['linkSummary'] {
  const outgoing = mockLimsLinks.filter(
    (link) => link.fromEntityId === entityId && !link.tombstone
  );
  const incoming = mockLimsLinks.filter((link) => link.toEntityId === entityId && !link.tombstone);
  const nameOf = (id: string) => mockLimsEntities.find((row) => row.id === id)?.name ?? id;
  return registryLinkSummary({ incoming, outgoing }, nameOf);
}

function buildRegistrySummary(entity: LimsEntity): LimsRegistrySummary {
  const sequence = entity.fields.sequence as DnaSequenceRef | undefined;
  const schemaSnapshot = buildSchemaSnapshot(entity);
  const sequenceSummary = registrySequenceSummary(sequence);
  return {
    id: entity.id,
    kind: entity.kind,
    schemaSnapshot,
    fieldValues: resolveEntityRecordFieldValues(schemaSnapshot, entity.fields, {
      length: sequenceSummary?.length,
      topology: sequenceSummary?.topology,
    }),
    schemaDisplayName: persistedSchemaEntityTypeLabel(schemaSnapshot),
    name: entity.name,
    registryId: entity.registryId ?? null,
    registrationStatus: entity.registrationStatus,
    domainStatus: entity.domainStatus,
    representation: buildRegistryRepresentation(entity, sequence),
    summary:
      sequence?.mode === 'file'
        ? `${sequence.topology} ${entity.kind} sequence, ${sequence.length} bp`
        : sequence?.mode === 'inline'
          ? entity.kind === 'oligo'
            ? 'Oligo sequence'
            : 'Stored sequence'
          : `${entity.kind} record`,
    sequenceSummary,
    linkSummary: buildLinkSummary(entity.id),
    searchableText: [entity.id, entity.kind, entity.name, entity.registrationStatus]
      .filter(Boolean)
      .join(' '),
    updatedAt: entity.updatedAt,
    archived: Boolean(entity.tombstone),
  };
}

function buildLinkedRegistryEntitySummary(
  link: LimsLink,
  entityId: string
): LimsRegistryLinkedEntitySummary {
  const entity = requireMockEntity(entityId);
  return {
    link,
    entity: linkedEntitySummary(entity),
    summary: buildRegistrySummary(entity),
  };
}

function buildRegistryPreview(input: LimsRegistryPreviewInput): LimsRegistryPreview {
  const entity = requireMockEntity(input.entityId);
  const outgoingLinks = mockLimsLinks
    .filter((link) => link.fromEntityId === entity.id && !link.tombstone)
    .map((link) => buildLinkedRegistryEntitySummary(link, link.toEntityId));
  const incomingLinks = mockLimsLinks
    .filter((link) => link.toEntityId === entity.id && !link.tombstone)
    .map((link) => buildLinkedRegistryEntitySummary(link, link.fromEntityId));
  return {
    entity,
    summary: buildRegistrySummary(entity),
    schemaSnapshot: buildSchemaSnapshot(entity),
    outgoingLinks,
    incomingLinks,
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
            if (
              input.representationKind &&
              summary.representation.kind !== input.representationKind
            ) {
              return false;
            }
            if (search && !summary.searchableText.toLowerCase().includes(search)) return false;
            return true;
          })
          .sort((a, b) => compareRegistrySummaries(a, b, input.sort ?? 'updated_desc'));
        const projects = await listWorkspaces();
        return {
          summaries: summaries.slice(offset, offset + limit),
          availableKinds: createRegistryQuery(input)(candidates).availableKinds,
          totalCount: summaries.length,
          limit,
          offset,
          availableProjects: registryProjectFacets(candidates, projects),
        };
      },
      getRegistryPreview: async (input) => buildRegistryPreview(input),
      getIdSchemes: async () => [],
      listSchemas: async () => [],
      linkEntities: async (input) => {
        const link = buildMockLink(input);
        mockLimsLinks.push(link);
        return link;
      },
      replaceOutgoingRelationships: async (input) => {
        let tombstoned = 0;
        const desired = new Set(
          input.relationships.map(
            (relationship) => `${relationship.type}\u0000${relationship.toEntityId}`
          )
        );
        for (const link of mockLimsLinks) {
          if (
            link.fromEntityId === input.entityId &&
            !link.tombstone &&
            !desired.has(`${link.type}\u0000${link.toEntityId}`)
          ) {
            link.tombstone = true;
            link.archivedAt = Date.now();
            tombstoned++;
          }
        }
        const active: LimsLink[] = [];
        for (const relationship of input.relationships) {
          const existing = mockLimsLinks.find(
            (link) =>
              link.fromEntityId === input.entityId &&
              link.toEntityId === relationship.toEntityId &&
              link.type === relationship.type
          );
          if (existing) {
            existing.payload = relationship.payload ?? {};
            existing.tombstone = false;
            existing.archivedAt = null;
            active.push(existing);
            continue;
          }
          const link = buildMockLink({
            fromEntityId: input.entityId,
            toEntityId: relationship.toEntityId,
            type: relationship.type,
            payload: relationship.payload,
            actor: input.actor,
            workspaceId: input.workspaceId,
          });
          mockLimsLinks.push(link);
          active.push(link);
        }
        return { active, tombstoned };
      },
      resetRegistry: async () => {
        resetBrowserMockLimsState();
        return { cleared: true, entityCount: 0 };
      },
    }
  );
}
