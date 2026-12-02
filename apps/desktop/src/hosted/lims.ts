import {
  deterministicSchemaId,
  persistedSchemaEntityTypeLabel,
} from '@waypoint/scientific-artifacts/shared/entity-types';
import { HostedCapabilityError } from './errors';
import {
  LIMS_ENTITY_KINDS,
  LIMS_BUILTIN_ENTITY_SCHEMAS,
  type LimsAuditRow,
  type LimsEntity,
  type LimsLink,
  type LimsSchemaDefinitionView,
  type LimsTelemetryInput,
} from '@waypoint/scientific-artifacts/shared/lims';
import type { ProjectableEntitySchemaRevisionSnapshot } from '@waypoint/scientific-artifacts/shared/entity-schema';
import { resolveEntityRecordFieldValues } from '../shared/entity-record';
import { createLimsEntityQuery } from '../shared/lims-entity-query';
import { createRegistryQuery } from '../shared/registry-query';
import type { PlatformBridge } from '../platform/types';
import type { HostedLimsDatabasePort, HostedLimsTableSnapshot, SqlRow } from './memory-db';

export interface HostedLimsOptions {
  readonly db?: HostedLimsDatabasePort;
  readonly getAccountId?: () => string | null;
  readonly subscribeAccountChange?: (listener: (accountId: string | null) => void) => () => void;
}

const EMPTY_LIMS_SNAPSHOT: HostedLimsTableSnapshot = {
  entities: [],
  links: [],
  schemas: [],
  schemaRevisions: [],
};

const BUILTIN_SCHEMA_NAMES = new Set(LIMS_BUILTIN_ENTITY_SCHEMAS.map((schema) => schema.name));
const limsDatabaseBinders = new WeakMap<object, (db: HostedLimsDatabasePort) => void>();

function isLimsDatabasePort(value: unknown): value is HostedLimsDatabasePort {
  return (
    Boolean(value) &&
    typeof value === 'object' &&
    typeof (value as HostedLimsDatabasePort).syncLimsTables === 'function' &&
    typeof (value as HostedLimsDatabasePort).setBeforeLimsRead === 'function'
  );
}

export function bindHostedLimsDatabase(lims: unknown, db: unknown): void {
  if (!lims || typeof lims !== 'object' || !isLimsDatabasePort(db)) return;
  limsDatabaseBinders.get(lims)?.(db);
}

export function createHostedLims(options: HostedLimsOptions = {}): PlatformBridge['lims'] {
  const entities: LimsEntity[] = [];
  const links: LimsLink[] = [];
  const schemaSnapshots = new Map<string, ProjectableEntitySchemaRevisionSnapshot>();
  let eventSeq = 0;
  let boundDb: HostedLimsDatabasePort | null = null;
  let activeAccountId: string | null = options.getAccountId?.() ?? null;

  function buildTableSnapshot(): HostedLimsTableSnapshot {
    const schemaById = new Map<string, SqlRow>();
    const revisionById = new Map<string, SqlRow>();
    const registerSnapshot = (snapshot: ProjectableEntitySchemaRevisionSnapshot) => {
      const serializedFields = JSON.stringify(snapshot.fields);
      if (!schemaById.has(snapshot.schemaId)) {
        schemaById.set(snapshot.schemaId, {
          id: snapshot.schemaId,
          kind: 'entity',
          name: snapshot.name,
          display_name: snapshot.displayName,
          description: snapshot.description ?? null,
          fields: serializedFields,
          current_revision_id: snapshot.schemaRevisionId,
          version: snapshot.version,
          builtin: BUILTIN_SCHEMA_NAMES.has(snapshot.name) ? 1 : 0,
          workspace_id: null,
          actor: null,
          event_seq: null,
          tombstone: 0,
          created_at: 0,
          updated_at: 0,
          archived_at: null,
        });
      }
      if (!revisionById.has(snapshot.schemaRevisionId)) {
        revisionById.set(snapshot.schemaRevisionId, {
          id: snapshot.schemaRevisionId,
          schema_id: snapshot.schemaId,
          version: snapshot.version,
          fields: serializedFields,
          actor: null,
          workspace_id: null,
          event_seq: null,
          tombstone: 0,
          created_at: 0,
          archived_at: null,
        });
      }
    };
    for (const snapshot of schemaSnapshots.values()) registerSnapshot(snapshot);
    const entityRows: SqlRow[] = entities.map((entity) => {
      const snapshot = schemaSnapshots.get(entity.schemaRevisionId) ?? hostedSchemaSnapshot(entity);
      registerSnapshot(snapshot);
      return {
        id: entity.id,
        kind: entity.kind,
        schema_id: entity.schemaId ?? snapshot.schemaId,
        schema_revision_id: entity.schemaRevisionId,
        name: entity.name,
        fields: JSON.stringify(entity.fields),
        registration_status: entity.registrationStatus,
        domain_status: entity.domainStatus,
        registry_id: entity.registryId,
        workspace_id: entity.workspaceId,
        actor: entity.actor,
        event_seq: entity.eventSeq,
        tombstone: entity.tombstone ? 1 : 0,
        created_at: entity.createdAt,
        updated_at: entity.updatedAt,
        archived_at: entity.archivedAt,
      };
    });
    const linkRows: SqlRow[] = links.map((link) => ({
      id: link.id,
      from_entity_id: link.fromEntityId,
      to_entity_id: link.toEntityId,
      type: link.type,
      payload: JSON.stringify(link.payload),
      workspace_id: link.workspaceId,
      actor: link.actor,
      event_seq: link.eventSeq,
      tombstone: link.tombstone ? 1 : 0,
      created_at: link.createdAt,
      updated_at: link.updatedAt,
      archived_at: link.archivedAt,
    }));
    return {
      entities: entityRows,
      links: linkRows,
      schemas: [...schemaById.values()],
      schemaRevisions: [...revisionById.values()],
    };
  }

  function syncToBoundDb(clearAll = false): void {
    if (!boundDb) return;
    boundDb.syncLimsTables(clearAll ? EMPTY_LIMS_SNAPSHOT : buildTableSnapshot(), clearAll);
  }

  function clearAllState(): void {
    entities.splice(0, entities.length);
    links.splice(0, links.length);
    schemaSnapshots.clear();
    eventSeq = 0;
    syncToBoundDb(true);
  }

  function ensureAccountScope(): void {
    if (!options.getAccountId) return;
    const currentAccountId = options.getAccountId();
    if (currentAccountId !== activeAccountId) {
      activeAccountId = currentAccountId;
      clearAllState();
    }
  }

  function attachDatabase(db: HostedLimsDatabasePort): void {
    if (boundDb === db) {
      ensureAccountScope();
      syncToBoundDb();
      return;
    }
    if (boundDb) boundDb.setBeforeLimsRead(null);
    boundDb = db;
    boundDb.setBeforeLimsRead(() => {
      ensureAccountScope();
      syncToBoundDb();
    });
    ensureAccountScope();
    syncToBoundDb();
  }

  if (options.db) attachDatabase(options.db);
  if (options.subscribeAccountChange) {
    options.subscribeAccountChange((nextAccountId) => {
      if (nextAccountId === null || nextAccountId !== activeAccountId) {
        activeAccountId = nextAccountId;
        clearAllState();
      }
    });
  }

  function requireEntity(id: string, includeArchived = false): LimsEntity {
    const entity = entities.find((row) => row.id === id && (includeArchived || !row.tombstone));
    if (!entity) throw new Error(`LIMS entity not found: ${id}`);
    return entity;
  }

  function summaryFor(entity: LimsEntity) {
    const outgoing = links.filter((link) => link.fromEntityId === entity.id && !link.tombstone);
    const incoming = links.filter((link) => link.toEntityId === entity.id && !link.tombstone);
    const representation =
      entity.kind === 'notebook'
        ? {
            kind: 'notebook' as const,
            label: 'Notebook',
            canOpen: true,
            openTarget: {
              kind: 'notebook' as const,
              entityId: entity.id,
              entityKind: entity.kind,
              label: entity.name,
              filePath:
                typeof entity.fields.packagePath === 'string'
                  ? entity.fields.packagePath
                  : undefined,
            },
          }
        : {
            kind: 'none' as const,
            label: entity.kind,
            canOpen: false,
          };
    const schemaSnapshot =
      schemaSnapshots.get(entity.schemaRevisionId) ?? hostedSchemaSnapshot(entity);
    return {
      id: entity.id,
      kind: entity.kind,
      schemaSnapshot,
      fieldValues: resolveEntityRecordFieldValues(schemaSnapshot, entity.fields),
      schemaDisplayName: persistedSchemaEntityTypeLabel(schemaSnapshot),
      eventSeq: entity.eventSeq,
      name: entity.name,
      registryId: entity.registryId,
      registrationStatus: entity.registrationStatus,
      domainStatus: entity.domainStatus,
      representation,
      summary:
        typeof entity.fields.packagePath === 'string'
          ? String(entity.fields.packagePath)
          : `${entity.kind} record`,
      linkSummary: {
        outgoingCount: outgoing.length,
        incomingCount: incoming.length,
        notable: outgoing.slice(0, 3).map((link) => ({
          type: link.type,
          label: link.type,
          entityId: link.toEntityId,
        })),
      },
      searchableText: `${entity.name} ${entity.kind} ${entity.registryId ?? ''}`.trim(),
      updatedAt: entity.updatedAt,
      archived: Boolean(entity.tombstone),
    };
  }

  const api: PlatformBridge['lims'] = {
    readCommittedPrimerSource: async () => null,
    readPrimerArtifactRevisionState: async () => ({ state: 'not_enrolled' }),
    revisePrimerArtifact: async () => {
      throw new HostedCapabilityError('lims.revisePrimerArtifact');
    },
    resumePrimerArtifactPublication: async () => {
      throw new HostedCapabilityError('lims.resumePrimerArtifactPublication');
    },
    reviewClassification: async () => ({ status: 'unavailable', reason: 'desktop_required' }),
    applyClassification: async () => {
      throw new HostedCapabilityError('lims.applyClassification');
    },
    ensureSeeded: async () => undefined,
    defineSchema: async () => {
      throw new HostedCapabilityError('lims.defineSchema');
    },
    refineSchema: async () => {
      throw new HostedCapabilityError('lims.refineSchema');
    },
    registerEntity: async (input) => {
      ensureAccountScope();
      const existing = entities.find((row) => row.id === (input.id ?? ''));
      if (existing) return existing;
      const now = input.createdAt ?? Date.now();
      if (input.schemaSnapshot) {
        schemaSnapshots.set(input.schemaSnapshot.schemaRevisionId, input.schemaSnapshot);
      }
      const entity: LimsEntity = {
        id: input.id ?? crypto.randomUUID(),
        kind: input.kind,
        schemaId: input.schemaSnapshot?.schemaId ?? null,
        schemaRevisionId:
          input.schemaRevisionId ??
          input.schemaSnapshot?.schemaRevisionId ??
          builtinSchemaView(input.kind)?.currentRevisionId ??
          `schema-entity-${input.kind}-v1`,
        name: input.name,
        registryId: null,
        fields: { ...input.fields },
        registrationStatus: input.registrationStatus ?? 'registered',
        domainStatus: input.domainStatus ?? null,
        workspaceId: input.workspaceId ?? null,
        actor: input.actor ?? 'hosted-user',
        eventSeq: ++eventSeq,
        tombstone: false,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
      };
      entities.push(entity);
      syncToBoundDb();
      return entity;
    },
    upgradeLegacyEntityArtifact: async () => ({ published: false }),
    repairEntityProjectionFromAudit: async (entityId) => {
      ensureAccountScope();
      return entities.some((entity) => entity.id === entityId);
    },
    reconstructLegacyAcceptedPlasmid: async () => {
      throw new HostedCapabilityError('lims.reconstructLegacyAcceptedPlasmid');
    },
    updateEntity: async (input) => {
      ensureAccountScope();
      const entity = requireEntity(input.id, true);
      if (input.name !== undefined) entity.name = input.name;
      if (input.fields) {
        entity.fields = input.replaceFields
          ? { ...input.fields }
          : { ...entity.fields, ...input.fields };
      }
      if (input.registrationStatus) entity.registrationStatus = input.registrationStatus;
      if (input.domainStatus !== undefined) entity.domainStatus = input.domainStatus;
      if (input.workspaceId !== undefined) entity.workspaceId = input.workspaceId;
      entity.eventSeq = ++eventSeq;
      entity.updatedAt = Date.now();
      syncToBoundDb();
      return entity;
    },
    revertEntity: async (input) => {
      ensureAccountScope();
      const entity = requireEntity(input.id, true);
      return { reverted: false, entity, reason: 'no-prior-edit' };
    },
    archiveEntity: async (input) => {
      ensureAccountScope();
      const entity = requireEntity(input.id);
      entity.tombstone = true;
      entity.archivedAt = Date.now();
      entity.updatedAt = entity.archivedAt;
      entity.eventSeq = ++eventSeq;
      syncToBoundDb();
      return entity;
    },
    restoreEntity: async (input) => {
      ensureAccountScope();
      const entity = requireEntity(input.id, true);
      entity.tombstone = false;
      entity.archivedAt = null;
      entity.updatedAt = Date.now();
      entity.eventSeq = ++eventSeq;
      syncToBoundDb();
      return entity;
    },
    getEntityHistory: async (input) => {
      ensureAccountScope();
      const entity = entities.find((row) => row.id === input.entityId);
      if (!entity) return [];
      return [
        {
          eventSeq: entity.eventSeq ?? 1,
          eventType: 'entity_registered' as const,
          label: 'Registered',
          actor: entity.actor,
          at: entity.createdAt,
          changes: [{ field: 'name', label: 'Name', kind: 'added' as const, after: entity.name }],
        },
      ];
    },
    linkEntities: async (input) => {
      ensureAccountScope();
      const link: LimsLink = {
        id: crypto.randomUUID(),
        fromEntityId: input.fromEntityId,
        toEntityId: input.toEntityId,
        type: input.type,
        payload: input.payload ?? {},
        workspaceId: input.workspaceId ?? null,
        actor: input.actor ?? 'hosted-user',
        eventSeq: ++eventSeq,
        tombstone: false,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        archivedAt: null,
      };
      links.push(link);
      syncToBoundDb();
      return link;
    },
    replaceOutgoingRelationships: async (input) => {
      ensureAccountScope();
      let tombstoned = 0;
      const desired = new Set(
        input.relationships.map(
          (relationship) => `${relationship.type}\u0000${relationship.toEntityId}`
        )
      );
      for (const link of links) {
        if (
          link.fromEntityId === input.entityId &&
          !link.tombstone &&
          !desired.has(`${link.type}\u0000${link.toEntityId}`)
        ) {
          link.tombstone = true;
          link.archivedAt = Date.now();
          tombstoned += 1;
        }
      }
      const active = [];
      for (const relationship of input.relationships) {
        const existing = links.find(
          (link) =>
            link.fromEntityId === input.entityId &&
            link.toEntityId === relationship.toEntityId &&
            link.type === relationship.type
        );
        if (existing) {
          existing.payload = relationship.payload ?? {};
          existing.tombstone = false;
          existing.archivedAt = null;
          existing.updatedAt = Date.now();
          active.push(existing);
          continue;
        }
        const created: LimsLink = {
          id: crypto.randomUUID(),
          fromEntityId: input.entityId,
          toEntityId: relationship.toEntityId,
          type: relationship.type,
          payload: relationship.payload ?? {},
          workspaceId: input.workspaceId ?? null,
          actor: input.actor ?? 'hosted-user',
          eventSeq: ++eventSeq,
          tombstone: false,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          archivedAt: null,
        };
        links.push(created);
        active.push(created);
      }
      syncToBoundDb();
      return { active, tombstoned };
    },
    queryEntities: async (input = {}) => {
      ensureAccountScope();
      return createLimsEntityQuery(input).selectProjectedRows(entities);
    },
    countEntitiesByKind: async () => {
      ensureAccountScope();
      const counts = new Map<string, number>(LIMS_ENTITY_KINDS.map((kind) => [kind, 0]));
      for (const entity of entities) {
        if (!entity.tombstone) {
          counts.set(entity.kind, (counts.get(entity.kind) ?? 0) + 1);
        }
      }
      return Object.fromEntries(counts);
    },
    applyImportBatch: async () => {
      throw new HostedCapabilityError('lims.applyImportBatch');
    },
    undoImportBatch: async (input) => ({
      batchId: input.batchId,
      tombstonedEntities: 0,
      tombstonedLinks: 0,
      skippedEntities: 0,
      skippedLinks: 0,
    }),
    pendingRefs: async () => [],
    confirmPendingRef: async () => {
      throw new HostedCapabilityError('lims.confirmPendingRef');
    },
    rejectPendingRefCandidate: async () => {
      throw new HostedCapabilityError('lims.rejectPendingRefCandidate');
    },
    dismissPendingRef: async () => undefined,
    restorePendingRef: async () => undefined,
    getRegistrationBadgeCandidates: async () => [],
    getAllPrimers: async () => [],
    queryRegistrySummaries: async (input = {}) => {
      ensureAccountScope();
      const {
        entities: selected,
        totalCount,
        limit,
        offset,
      } = createRegistryQuery(input)(entities);
      return {
        summaries: selected.map((entity) => summaryFor(entity)),
        totalCount,
        limit,
        offset,
      };
    },
    getRegistryPreview: async (input) => {
      ensureAccountScope();
      const entity = requireEntity(input.entityId, true);
      const summary = summaryFor(entity);
      return {
        entity,
        summary,
        schemaSnapshot: summary.schemaSnapshot,
        outgoingLinks: links
          .filter((link) => link.fromEntityId === entity.id && !link.tombstone)
          .map((link) => {
            const target = entities.find((row) => row.id === link.toEntityId);
            return {
              link,
              entity: {
                id: target?.id ?? link.toEntityId,
                kind: target?.kind ?? 'unknown',
                name: target?.name ?? link.toEntityId,
                registrationStatus: target?.registrationStatus ?? 'registered',
                domainStatus: target?.domainStatus ?? null,
              },
              summary: target ? summaryFor(target) : summary,
            };
          }),
        incomingLinks: [],
      };
    },
    queryRecordRelationshipTargets: async () => ({ targets: [], hasMore: false }),
    getIdSchemes: async () => [],
    listSchemas: async () =>
      LIMS_BUILTIN_ENTITY_SCHEMAS.map((schema) => builtinSchemaView(schema.name)!).sort((a, b) =>
        a.entityKind.localeCompare(b.entityKind)
      ),
    setIdScheme: async (input) => ({
      kind: input.kind,
      prefix: input.prefix ?? '',
      padWidth: input.padWidth ?? 6,
      nextSeq: 1,
      enabled: input.enabled ?? true,
      updatedAt: Date.now(),
    }),
    backfillRegistryIds: async () => ({ assigned: 0, byKind: {} }),
    getStrainGenomeSummaries: async () => ({ summaries: {} }),
    seedDemoDataset: async () => {
      throw new HostedCapabilityError('lims.seedDemoDataset');
    },
    seedMockDemo: async () => {
      throw new HostedCapabilityError('lims.seedMockDemo');
    },
    seedPracticeDemo: async () => {
      throw new HostedCapabilityError('lims.seedPracticeDemo');
    },
    seedStarterRegistry: async () => {
      throw new HostedCapabilityError('lims.seedStarterRegistry');
    },
    resetRegistry: async () => {
      ensureAccountScope();
      clearAllState();
      return { cleared: true as const, entityCount: 0 as const };
    },
    recordStrainParentGenome: async () => {
      throw new HostedCapabilityError('lims.recordStrainParentGenome');
    },
    attachGenomeHypothesis: async () => {
      throw new HostedCapabilityError('lims.attachGenomeHypothesis');
    },
    attachVerifiedGenome: async () => {
      throw new HostedCapabilityError('lims.attachVerifiedGenome');
    },
    getStrainGenomeSummary: async () => {
      throw new HostedCapabilityError('lims.getStrainGenomeSummary');
    },
    logTelemetry: async (input) => hostedTelemetryRow(input),
  };

  limsDatabaseBinders.set(api, attachDatabase);
  return api;
}

function builtinSchemaView(kind: string): LimsSchemaDefinitionView | null {
  const schema = LIMS_BUILTIN_ENTITY_SCHEMAS.find((candidate) => candidate.name === kind);
  if (!schema) return null;
  const schemaId = deterministicSchemaId('entity', schema.name);
  const version = schema.version ?? 1;
  return {
    schemaId,
    currentRevisionId: `${schemaId}-v${version}`,
    entityKind: schema.name,
    baseKind: schema.baseKind ?? schema.name,
    displayName: schema.displayName,
    description: schema.description,
    version,
    builtin: true,
    fields: schema.fields.map((field) => ({ ...field })),
  };
}

function hostedSchemaSnapshot(entity: LimsEntity): ProjectableEntitySchemaRevisionSnapshot {
  const builtin = LIMS_BUILTIN_ENTITY_SCHEMAS.find((schema) => schema.name === entity.kind);
  return {
    schemaId: entity.schemaId ?? `schema-entity-${entity.kind}`,
    schemaRevisionId: entity.schemaRevisionId,
    name: entity.kind,
    displayName: builtin?.displayName ?? entity.kind,
    description: builtin?.description,
    baseKind: builtin?.baseKind ?? entity.kind,
    version: builtin?.version ?? 1,
    fields: (
      builtin?.fields ??
      Object.keys(entity.fields).map((key) => ({ key, label: key, type: 'text' as const }))
    ).map((field) => ({ ...field })),
  };
}

function hostedTelemetryRow(input: LimsTelemetryInput): LimsAuditRow {
  return {
    id: crypto.randomUUID(),
    event_seq: 0,
    schema_version: null,
    idempotency_key: null,
    operation_id: null,
    event_type: input.eventType,
    subject_table: input.subjectTable ?? null,
    subject_id: input.subjectId ?? null,
    batch_id: null,
    actor: input.actor ?? null,
    actor_client_id: null,
    actor_user_id: null,
    workspace_id: input.workspaceId ?? null,
    before: null,
    after: null,
    payload: input.payload ? JSON.stringify(input.payload) : null,
    prev_hash: null,
    hash: null,
    tombstone: 0,
    created_at: Date.now(),
  };
}
