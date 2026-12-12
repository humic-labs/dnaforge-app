import { sha256BufferHex } from '../shared/sha256';
import {
  evaluateRowMutation,
  evaluateSelect,
  parseSqlStatement,
  type SqlRow,
  type SqlValue,
} from '../hosted/memory-sql';
import type { ChatEntityReferenceIpcRow } from '../shared/chat-turn-ipc';
import {
  assertEntityReferenceMolecularTarget,
  isFrozenMolecularReference,
  sameEntityReferenceContent,
  updatedEntityReferenceRow,
  validatePreparedEntityReferenceRow,
  type EntityReferenceUpdates,
  type EntityReferenceRevisionInput,
  type EntityReferenceRevisionRow,
} from '../shared/entity-reference-ipc';
import {
  normalizeCatalogPlacement,
  upsertMemoryCatalogLink,
  type CatalogEntityLinkInput,
  type CatalogEntityLinkRow,
  type CatalogEventInput,
  type CatalogEventRow,
  type CatalogEntityPresentationInput,
  type CatalogWorkspacePlacementInput,
  type CatalogWorkspacePlacementRow,
  type RestoreCatalogProviderBindingInput,
  type ArchiveSupersededNotebookCatalogInput,
} from '../shared/catalog-associations';

import { workspaceScopeKey } from '../shared/workspace-scoped-identity';
import {
  normalizeWorkspaceTimestamp,
  type WorkspaceOwnerDiscovery,
} from '../shared/workspace-access';
import {
  pathIsAtOrUnder,
  pathRelativeToBoundary,
  rebasePath,
} from '@waypoint/scientific-artifacts/shared/path-boundary';
import { inferCatalogFileKind } from '../shared/catalog-file-kind';
import { isSequencePackageFileKind } from '../db/sequence-package';
import {
  planCatalogEntityRegistration,
  workspaceFileCatalogRegistration,
  CATALOG_ROLLBACK_RETAINED_MESSAGE,
  CATALOG_RESET_RETAINED_MESSAGE,
  type CatalogFileFingerprint,
  type CatalogWorkspaceFileRegistrationRequest,
  type CatalogFileRebindRequest,
  type CatalogEntityRollbackRequest,
  type CatalogProjectionClearResult,
  type CatalogEntityRegistrationRequest,
  type CatalogEntityRow,
} from '../shared/catalog-registration';

import {
  findCatalogMemoryBindingOwner,
  planCatalogMemoryFileBinding,
  type CatalogFileBindingRequest,
  type CatalogFileBindingRow,
} from '../shared/catalog-binding';

const mockStorage = new Map<string, unknown[]>();

const queryStore = {
  getRows: (table: string) => (mockStorage.get(table.toLowerCase()) ?? []) as SqlRow[],
};

function assertMockCanHonourPredicates(sql: string): void {
  const whereIndex = sql.toLowerCase().indexOf('where');
  if (whereIndex === -1) return;
  const clause = sql.slice(whereIndex).split(/\border\s+by\b|\bgroup\s+by\b|\blimit\b/i)[0];

  const unsupported = [
    ...clause.matchAll(/(?:where|and|or)\s+(?:\w+\.)?(\w+)\s*(<=|>=|<>|!=|<|>)\s*/gi),
  ].map((match) => `${match[1]} ${match[2]}`);

  for (const keyword of ['between', 'glob', 'regexp']) {
    if (new RegExp(`\\b${keyword}\\b`, 'i').test(clause)) unsupported.push(keyword.toUpperCase());
  }

  if (unsupported.length > 0) {
    throw new Error(
      `[MockDB] refusing a query whose WHERE clause it cannot honour: ${unsupported.join(', ')}.\n` +
        `SQL: ${sql.replace(/\s+/g, ' ').trim().slice(0, 300)}`
    );
  }
}

function rowsIn<T>(name: string, storage = mockStorage): T[] {
  const rows = storage.get(name);
  if (rows) return rows as T[];
  const created: T[] = [];
  storage.set(name, created);
  return created;
}

function workspaceAtRoot(root: string | null | undefined) {
  const rows = rowsIn<{ id: number; path: string; repo_uuid?: string | null }>('workspaces');
  return rows.find((row) => row.path === root);
}

export const browserMemoryDatabase = {
  async createEntityReference(row: ChatEntityReferenceIpcRow): Promise<ChatEntityReferenceIpcRow> {
    validatePreparedEntityReferenceRow(row);
    const rows = rowsIn<ChatEntityReferenceIpcRow>('entity_references');
    assertEntityReferenceMolecularTarget(row, (id) => rows.find((row) => row.id === id) ?? null);
    const existing = rows.find((item) => item.id === row.id);
    if (existing) {
      if (!sameEntityReferenceContent(existing, row))
        throw new Error(
          'The entity reference ID already belongs to another immutable target or content.'
        );
      return { ...existing };
    }
    rows.push({ ...row });
    return { ...row };
  },
  async updateEntityReference(id: string, updates: EntityReferenceUpdates): Promise<void> {
    const rows = rowsIn<ChatEntityReferenceIpcRow>('entity_references');
    const index = rows.findIndex((row) => row.id === id);
    if (index < 0) return;
    const row = updatedEntityReferenceRow(rows[index], updates);
    assertEntityReferenceMolecularTarget(row, (id) => rows.find((row) => row.id === id) ?? null);
    rows[index] = { ...row };
  },
  async deleteEntityReference(id: string): Promise<void> {
    const rows = rowsIn<ChatEntityReferenceIpcRow>('entity_references');
    const row = rows.find((row) => row.id === id);
    if (!row) return;
    if (isFrozenMolecularReference(row))
      throw new Error(
        'Saved molecular snapshots and their targets are immutable and cannot be deleted here.'
      );
    mockStorage.set(
      'entity_references',
      rows.filter((row) => row.id !== id)
    );
  },
  async setEntityReferenceWorkspaceRootPathIfMissing(
    id: string,
    root: string
  ): Promise<string | null> {
    const rows = rowsIn<ChatEntityReferenceIpcRow>('entity_references');
    const row = rows.find((row) => row.id === id);
    if (!row) return null;
    if (row.workspace_root_path) return row.workspace_root_path;
    const candidates = row.workspace_scope?.startsWith('folders:')
      ? JSON.parse(row.workspace_scope.slice('folders:'.length))
      : [];
    if (!Array.isArray(candidates) || !candidates.includes(root))
      throw new Error('The reference root is not established by its saved ownership evidence.');
    row.workspace_root_path = root;
    row.updated_at = Date.now();
    return root;
  },
  async recordEntityReferenceRevision(
    input: EntityReferenceRevisionInput
  ): Promise<EntityReferenceRevisionRow> {
    if (
      !rowsIn<ChatEntityReferenceIpcRow>('entity_references').some(
        (row) => row.id === input.referenceId
      )
    )
      throw new Error('The reference revision target is unavailable.');
    const rows = rowsIn<EntityReferenceRevisionRow>('entity_reference_revisions');
    const row = {
      id: crypto.randomUUID(),
      reference_id: input.referenceId,
      revision_number:
        Math.max(
          0,
          ...rows
            .filter((row) => row.reference_id === input.referenceId)
            .map((row) => row.revision_number)
        ) + 1,
      changed_by: input.changedBy,
      change_type: input.changeType,
      previous_state: input.previousState ? JSON.stringify(input.previousState) : null,
      new_state: input.newState ? JSON.stringify(input.newState) : null,
      created_at: Date.now(),
    };
    rows.push(row);
    return { ...row };
  },

  async linkCatalogEntities(input: CatalogEntityLinkInput): Promise<CatalogEntityLinkRow> {
    const entities = rowsIn<CatalogEntityRow>('catalog_entities');
    if (
      ![input.sourceEntityId, input.targetEntityId].every((id) =>
        entities.some((entity) => entity.id === id)
      )
    )
      throw new Error('Catalog link endpoint does not exist.');
    const links = rowsIn<CatalogEntityLinkRow>('catalog_entity_links');
    return upsertMemoryCatalogLink(
      links,
      input,
      input.evidence == null ? null : JSON.stringify(input.evidence)
    );
  },

  async recordCatalogEvent(input: CatalogEventInput): Promise<CatalogEventRow> {
    const row = {
      id: input.id ?? crypto.randomUUID(),
      entity_id: input.entityId,
      event_type: input.eventType,
      actor: input.actor ?? 'user',
      summary: input.summary ?? null,
      payload: input.payload == null ? null : JSON.stringify(input.payload),
      created_at: input.createdAt ?? Date.now(),
    };
    const rows = rowsIn<CatalogEventRow>('catalog_entity_events');
    const existing = rows.find((event) => event.id === row.id);
    if (existing) return existing;
    rows.push(row);
    return row;
  },

  async updateCatalogEntityPresentation(
    input: CatalogEntityPresentationInput
  ): Promise<CatalogEntityRow | null> {
    const entity = rowsIn<CatalogEntityRow>('catalog_entities').find(
      (row) => row.id === input.entityId
    );
    if (!entity) return null;
    if (input.name !== undefined) entity.name = input.name;
    if (input.metadataPatch)
      entity.metadata = JSON.stringify({
        ...JSON.parse(entity.metadata ?? '{}'),
        ...input.metadataPatch,
      });
    entity.updated_at = Date.now();
    return entity;
  },

  async writeCatalogWorkspacePlacement(
    input: CatalogWorkspacePlacementInput
  ): Promise<CatalogWorkspacePlacementRow> {
    const normalized = normalizeCatalogPlacement(input);
    const entity = rowsIn<CatalogEntityRow>('catalog_entities').find(
      (row) => row.id === input.entityId
    );
    if (!entity || entity.workspace_id !== input.workspaceId)
      throw new Error('Catalog workspace placement must use its entity workspace.');
    const rows = rowsIn<CatalogWorkspacePlacementRow>('catalog_workspace_placements');
    if (
      normalized.status === 'active' &&
      rows.some(
        (row) =>
          row.entity_id !== input.entityId &&
          row.workspace_id === input.workspaceId &&
          row.parent_relative_path === normalized.parentRelativePath &&
          row.normalized_sibling_name === normalized.normalizedSiblingName &&
          row.status === 'active'
      )
    )
      throw new Error('Catalog placement sibling already exists.');
    const existing = rows.find((row) => row.entity_id === input.entityId);
    const now = Date.now();
    const row = {
      entity_id: input.entityId,
      workspace_id: input.workspaceId,
      parent_relative_path: normalized.parentRelativePath,
      display_name: normalized.displayName,
      normalized_sibling_name: normalized.normalizedSiblingName,
      presentation_kind: normalized.presentationKind,
      status: normalized.status,
      created_at: existing?.created_at ?? now,
      updated_at: now,
    };
    if (existing) Object.assign(existing, row);
    else rows.push(row);
    return row;
  },

  async removeCatalogWorkspacePlacement(
    entityId: string,
    mode: 'hide' | 'delete'
  ): Promise<boolean> {
    const rows = rowsIn<CatalogWorkspacePlacementRow>('catalog_workspace_placements');
    const index = rows.findIndex((row) => row.entity_id === entityId);
    if (index < 0 || (mode === 'hide' && rows[index].status === 'hidden')) return false;
    if (mode === 'delete') rows.splice(index, 1);
    else Object.assign(rows[index], { status: 'hidden', updated_at: Date.now() });
    return true;
  },

  async restoreCatalogProviderBinding(input: RestoreCatalogProviderBindingInput): Promise<void> {
    const rows = rowsIn<Record<string, unknown>>('catalog_provider_bindings');
    const id = `pb:${input.provider}:${input.objectClass}:${input.stableObjectId}:${input.entityId}`;
    const existing = rows.find((row) => row.id === id);
    const row = {
      id,
      provider: input.provider,
      stable_object_id: input.stableObjectId,
      object_class: input.objectClass,
      entity_id: input.entityId,
      binding_kind: input.bindingKind,
      provider_account_hint: input.providerAccountHint ?? null,
      canonical_url: input.canonicalUrl ?? null,
      evidence_json: JSON.stringify(input.evidence),
      created_at: existing?.created_at ?? Date.now(),
      updated_at: Date.now(),
    };
    if (existing) Object.assign(existing, row);
    else rows.push(row);
  },

  async archiveSupersededNotebookCatalog(
    input: ArchiveSupersededNotebookCatalogInput
  ): Promise<void> {
    const rows = rowsIn<CatalogEntityRow>('catalog_entities');
    const source = rows.find((row) => row.id === input.sourceEntityId);
    const successor = rows.find((row) => row.id === input.successorEntityId);
    const bindings = rowsIn<CatalogFileBindingRow>('catalog_entity_files');
    if (
      !source ||
      !successor ||
      source.workspace_id !== input.workspaceId ||
      successor.workspace_id !== input.workspaceId ||
      !bindings.some(
        (binding) =>
          binding.entity_id === successor.id &&
          binding.workspace_id === input.workspaceId &&
          binding.status === 'current'
      ) ||
      bindings.some((binding) => binding.entity_id === source.id && binding.status === 'current')
    )
      throw new Error('Legacy notebook projection could not be retired after scoped recovery');
    source.status = 'archived';
    source.updated_at = Date.now();
  },

  async ensureSequenceIndex(
    input: import('../shared/sequence-index-command').SequenceIndexRequest
  ): Promise<number> {
    const workspaces = rowsIn<{ id: number; path: string }>('workspaces');
    const owner = input.workspaceRoot
      ? workspaces.find((row) => row.path === input.workspaceRoot)
      : workspaces
          .filter((row) => pathIsAtOrUnder(input.filePath, row.path))
          .sort((a, b) => b.path.length - a.path.length)[0];
    if (!owner) throw new Error('Sequence mock owner is unavailable.');
    const files = rowsIn<Record<string, unknown>>('indexed_files');
    let file = files.find((row) => row.path === input.filePath);
    if (!file) {
      file = {
        id: Math.max(0, ...files.map((row) => Number(row.id))) + 1,
        workspace_id: owner.id,
        path: input.filePath,
        name: input.filePath.split('/').pop(),
        extension: input.filePath.split('.').pop(),
        indexed_at: Date.now(),
      };
      files.push(file);
    }
    const rows = rowsIn<Record<string, unknown>>('sequences');
    const existing = rows.find((row) => row.document_id === input.documentId);
    if (existing) return Number(existing.id);
    const sequence = {
      id: Math.max(0, ...rows.map((row) => Number(row.id))) + 1,
      file_id: file.id,
      document_id: input.documentId,
      name: file.name,
      length: 0,
      circular: 0,
    };
    rows.push(sequence);
    return Number(sequence.id);
  },

  async ensureWorkspaceOwner(
    root: string,
    access?: 'writable' | 'reference',
    discovery?: WorkspaceOwnerDiscovery
  ): Promise<number> {
    const rows = rowsIn<Record<string, unknown>>('workspaces');
    const existing = rows.find((row) => row.path === root);
    if (existing) {
      if (discovery?.recordOpen && (existing.archived_at != null || existing.trashed_at != null))
        throw new Error('Restore the owning project before opening it.');
      for (const column of ['created_at', 'last_opened_at', 'archived_at', 'trashed_at']) {
        if (typeof existing[column] === 'number')
          existing[column] = normalizeWorkspaceTimestamp(existing[column]);
      }
      if (access === 'writable' && existing.access_mode === 'reference')
        throw new Error(
          'A reference workspace cannot acquire write authority through discovery. Import an editable copy.'
        );
      if (access === 'reference') existing.access_mode = access;
      if (discovery?.recordOpen) existing.last_opened_at = Date.now();
      existing.repo_uuid ??= null;
      existing.archived_at ??= null;
      existing.trashed_at ??= null;
      return existing.id as number;
    }
    const id = Math.max(0, ...rows.map((row) => row.id as number)) + 1;
    const now = Date.now();
    rows.push({
      id,
      path: root,
      name:
        discovery?.name ??
        (root
          .replace(/[\\/]+$/, '')
          .split(/[\\/]/)
          .pop() ||
          'Project'),
      created_at: now,
      last_opened_at: now,
      access_mode: access ?? 'writable',
      repo_uuid: null,
      archived_at: null,
      trashed_at: null,
    });
    return id;
  },

  async setCatalogFileState(
    path: string,
    state: 'missing' | 'historical',
    reason: string
  ): Promise<CatalogFileBindingRow | null> {
    if (!['missing', 'historical'].includes(state))
      throw new Error('Catalog file state request is invalid.');
    const file = rowsIn<CatalogFileBindingRow>('catalog_entity_files').find(
      (file) => file.path === path
    );
    if (!file || (state === 'missing' && file.status !== 'current' && file.status !== 'missing'))
      return file ?? null;
    const eventType = state === 'missing' ? 'file_missing' : 'file_historical';
    const events = rowsIn<CatalogEventRow>('catalog_entity_events');
    if (file.status === state) {
      const last = events
        .filter(
          (event) =>
            event.entity_id === file.entity_id &&
            event.event_type === eventType &&
            JSON.parse(String(event.payload)).path === path
        )
        .at(-1);
      if (!last || JSON.parse(String(last.payload)).reason === reason) return file;
    }
    const now = Date.now();
    if (file.status !== state) {
      file.status = state;
      if (state === 'missing') file.missing_since = now;
      file.updated_at = now;
    }
    events.push({
      id: crypto.randomUUID(),
      entity_id: file.entity_id,
      event_type: eventType,
      actor: 'user',
      summary:
        state === 'missing'
          ? 'Catalog file binding is missing on disk'
          : 'Catalog file binding is historical',
      payload: JSON.stringify({ path, reason, fileKind: file.file_kind }),
      created_at: now,
    });
    return file;
  },

  async refreshCatalogFileFingerprints(files: readonly CatalogFileFingerprint[]): Promise<void> {
    const current = rowsIn<CatalogFileBindingRow>('catalog_entity_files');
    for (const file of files) {
      const row = current.find((row) => row.id === file.id);
      if (
        !row ||
        row.status !== 'current' ||
        !row.object_uuid ||
        ['entity_id', 'workspace_id', 'path', 'object_uuid', 'file_kind'].some(
          (key) =>
            row[key as keyof CatalogFileBindingRow] !== file[key as keyof CatalogFileFingerprint]
        )
      )
        throw new Error(
          'Native sequence binding changed during Git discovery. Retry workspace reconciliation.'
        );
    }
    for (const file of files) {
      const row = current.find((row) => row.id === file.id)!;
      Object.assign(row, {
        content_hash: file.content_hash,
        size_bytes: file.size_bytes,
        modified_at: file.modified_at ?? row.modified_at,
        last_seen_at: Date.now(),
        updated_at: Date.now(),
      });
    }
  },

  async releaseMissingCatalogFilePath(
    file: CatalogFileBindingRow,
    replacementEntityId: string
  ): Promise<void> {
    const files = rowsIn<CatalogFileBindingRow>('catalog_entity_files');
    const row = files.find((row) => row.id === file.id);
    if (
      !row ||
      row.status !== 'missing' ||
      row.entity_id === replacementEntityId ||
      ['entity_id', 'path', 'object_uuid', 'content_hash'].some(
        (key) =>
          row[key as keyof CatalogFileBindingRow] !== file[key as keyof CatalogFileBindingRow]
      )
    )
      throw new Error('Catalog file ownership changed before its missing path could be released.');
    mockStorage.set(
      'catalog_entity_files',
      files.filter((row) => row.id !== file.id)
    );
    rowsIn('catalog_entity_events').push({
      id: crypto.randomUUID(),
      entity_id: file.entity_id,
      event_type: 'file_path_reuse',
      actor: 'user',
      summary: 'Preserved missing file identity before filename reuse',
      payload: JSON.stringify({ previousFile: file, replacementEntityId }),
      created_at: Date.now(),
    });
  },

  async registerWorkspaceFile(
    input: CatalogWorkspaceFileRegistrationRequest
  ): Promise<CatalogEntityRow> {
    const staged = new Map(mockStorage);
    const row = registerWorkspaceFile(staged, input);
    for (const name of ['catalog_entities', 'catalog_entity_files', 'catalog_entity_events']) {
      mockStorage.set(name, rowsIn(name, staged));
    }
    return row;
  },
  rebindCatalogFiles: async (input: CatalogFileRebindRequest) =>
    rebindCatalogFiles(mockStorage, input),

  async clearCatalogProjection(workspaceRoot: string): Promise<CatalogProjectionClearResult> {
    const workspace = workspaceAtRoot(workspaceRoot);
    const workspaceId = workspace?.id ?? null;
    if (
      workspaceId !== null &&
      ['catalog_entities', 'catalog_entity_files'].some((table) =>
        rowsIn<{ workspace_id: number | null }>(table).some(
          (row) => row.workspace_id === workspaceId
        )
      )
    )
      throw new Error(CATALOG_RESET_RETAINED_MESSAGE);
    return { workspaceId, entities: 0, files: 0, links: 0, events: 0 };
  },

  async deleteCatalogEntityIfUnbound(entityId: string): Promise<boolean> {
    if (
      rowsIn<CatalogFileBindingRow>('catalog_entity_files').some(
        (file) => file.entity_id === entityId
      )
    )
      return false;
    const entities = rowsIn<CatalogEntityRow>('catalog_entities');
    if (!entities.some((entity) => entity.id === entityId)) return false;
    throw new Error(CATALOG_ROLLBACK_RETAINED_MESSAGE);
  },

  async deleteCatalogEntityWithExactBinding(input: CatalogEntityRollbackRequest): Promise<boolean> {
    const files = rowsIn<CatalogFileBindingRow>('catalog_entity_files');
    const matches = files.filter((file) => file.entity_id === input.entityId);
    const entities = rowsIn<CatalogEntityRow>('catalog_entities');
    const entity = entities.find((entity) => entity.id === input.entityId);
    if (
      matches.length !== 1 ||
      matches[0].path !== input.path ||
      matches[0].file_kind !== input.fileKind ||
      matches[0].workspace_id !== entity?.workspace_id
    )
      return false;
    throw new Error(CATALOG_ROLLBACK_RETAINED_MESSAGE);
  },

  registerCatalogEntity: async (input: CatalogEntityRegistrationRequest) =>
    registerCatalogEntity(mockStorage, input),

  bindCatalogEntityFile: async (input: CatalogFileBindingRequest) =>
    bindCatalogEntityFile(mockStorage, input),

  async execute(
    sql: string,
    params?: unknown[]
  ): Promise<{ changes: number; lastInsertRowid: number }> {
    console.log(`[MockDB] Execute: ${sql.slice(0, 100)}...`, params);

    const trimmed = sql.trim();
    if (/^(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)\b/i.test(trimmed)) {
      throw new Error(
        `[MockDB] refusing transactional SQL. Browser fixtures do not implement SQLite transactions. SQL: ${trimmed.slice(0, 120)}`
      );
    }
    if (/^(update|delete)\b/i.test(trimmed)) {
      const stmt = parseSqlStatement(sql);
      if (stmt.kind !== 'update' && stmt.kind !== 'delete')
        throw new Error('[MockDB] Expected an UPDATE or DELETE statement');
      const key = stmt.table.toLowerCase();
      const result = evaluateRowMutation(
        stmt,
        key,
        queryStore.getRows(key),
        queryStore,
        (params ?? []) as SqlValue[]
      );
      if (result.changes) mockStorage.set(key, result.rows);
      return { changes: result.changes, lastInsertRowid: 0 };
    }

    if (/\binsert\s+or\s+ignore\b/i.test(trimmed)) {
      throw new Error(
        `[MockDB] refusing INSERT OR IGNORE. Browser fixtures do not implement SQLite conflict handling.`
      );
    }

    if (sql.trim().toLowerCase().startsWith('create table')) {
      return { changes: 0, lastInsertRowid: 0 };
    }

    if (sql.trim().toLowerCase().startsWith('create index')) {
      return { changes: 0, lastInsertRowid: 0 };
    }

    if (sql.trim().toLowerCase().startsWith('alter table')) {
      return { changes: 0, lastInsertRowid: 0 };
    }

    const insertMatch = sql.match(/insert\s+(?:or\s+(?:replace|ignore)\s+)?into\s+(\w+)/i);
    if (insertMatch) {
      const table = insertMatch[1].toLowerCase();
      const rows = mockStorage.get(table) || [];

      const row: Record<string, unknown> = {};
      if (params) {
        const colMatch = sql.match(/\(([^)]+)\)\s*VALUES/i);
        if (colMatch) {
          const columns = colMatch[1].split(',').map((c) => c.trim().toLowerCase());
          for (let i = 0; i < columns.length && i < params.length; i++) {
            row[columns[i]] = params[i];
          }
        }

        if (
          sql.toLowerCase().includes('or replace') &&
          table === 'settings' &&
          row.key !== undefined
        ) {
          const existing = rows as Array<{ key: string }>;
          const idx = existing.findIndex((r) => r.key === row.key);
          if (idx >= 0) existing.splice(idx, 1);
        }

        if (table === 'workspaces') {
          row.id ??= rows.length + 1;
          row.repo_uuid ??= null;
          row.archived_at ??= null;
          row.trashed_at ??= null;
        }
      }

      if (table === 'conversations' && row.title_locked === undefined) row.title_locked = 0;
      rows.push(row);
      mockStorage.set(table, rows);
      const insertedRowid = typeof row.id === 'number' ? row.id : rows.length;
      return { changes: 1, lastInsertRowid: insertedRowid };
    }

    return { changes: 0, lastInsertRowid: 0 };
  },

  async select<T>(sql: string, params?: unknown[]): Promise<T> {
    console.log(`[MockDB] Select: ${sql.slice(0, 100)}...`, params);

    if (sql.trim().toLowerCase().startsWith('pragma')) {
      return [] as T;
    }

    if (!/\bfrom\s+\w+/i.test(sql)) return [] as T;
    assertMockCanHonourPredicates(sql);

    const statement = parseSqlStatement(sql);
    if (statement.kind !== 'select') throw new Error('[MockDB] Expected a SELECT statement');
    return evaluateSelect(statement, queryStore, (params ?? []) as SqlValue[]) as T;
  },
};

function registerWorkspaceFile(
  storage: typeof mockStorage,
  input: CatalogWorkspaceFileRegistrationRequest
): CatalogEntityRow {
  const files = rowsIn<CatalogFileBindingRow>('catalog_entity_files', storage);
  const workspace = workspaceAtRoot(input.workspaceRoot);
  const current = files.find((file) => file.path === input.path);
  if (current) {
    const owner = rowsIn<CatalogEntityRow>('catalog_entities', storage).find(
      (entity) => entity.id === current.entity_id
    );
    if (
      !owner ||
      owner.workspace_id !== (workspace?.id ?? null) ||
      current.workspace_id !== owner.workspace_id
    )
      throw new Error('Discovered file must use its existing entity workspace owner.');
    if (!owner.locator.startsWith('file://')) {
      bindCatalogEntityFile(storage, {
        ...input,
        entityId: owner.id,
        fileKind: current.file_kind,
      });
      return owner;
    }
  }
  if (!current && input.contentHash?.startsWith('sha256:')) {
    const candidates = files.filter(
      (file) =>
        file.status === 'missing' &&
        file.object_uuid &&
        file.content_hash === input.contentHash &&
        file.workspace_id === (workspace?.id ?? null)
    );
    if (candidates.length === 1) {
      const candidate = candidates[0];
      const entity = rowsIn<CatalogEntityRow>('catalog_entities', storage).find(
        (entity) => entity.id === candidate.entity_id
      );
      if (
        entity?.locator === `file://${candidate.path}` &&
        entity.workspace_id === (workspace?.id ?? null)
      )
        rebindCatalogFiles(storage, {
          oldPath: candidate.path,
          newPath: input.path,
          workspaceRoot: input.workspaceRoot,
          actor: 'file-discovery',
        });
    }
  }
  const row = registerCatalogEntity(storage, workspaceFileCatalogRegistration(input));
  bindCatalogEntityFile(storage, { ...input, entityId: row.id });
  return row;
}

function rebindCatalogFiles(storage: typeof mockStorage, input: CatalogFileRebindRequest) {
  if (input.oldPath === input.newPath) return { updated: 0, missingOldPath: false };
  const files = rowsIn<CatalogFileBindingRow>('catalog_entity_files', storage);
  const entities = rowsIn<CatalogEntityRow>('catalog_entities', storage);
  const workspace = workspaceAtRoot(input.workspaceRoot);
  const matches = files.filter((file) => pathIsAtOrUnder(file.path, input.oldPath));
  if (
    input.workspaceRoot &&
    (!workspace ||
      !pathIsAtOrUnder(input.oldPath, input.workspaceRoot) ||
      !pathIsAtOrUnder(input.newPath, input.workspaceRoot))
  )
    throw new Error('Catalog relocation must remain inside its workspace owner.');
  for (const file of matches) {
    const entity = entities.find((entity) => entity.id === file.entity_id);
    if (
      !entity ||
      entity.workspace_id !== (workspace?.id ?? null) ||
      file.workspace_id !== entity.workspace_id
    )
      throw new Error('Catalog relocation must use the exact entity workspace owner.');
    const destination = rebasePath(file.path, input.oldPath, input.newPath);
    if (files.some((other) => other.path === destination && !matches.includes(other)))
      throw new Error('Catalog relocation destination belongs to another entity.');
    if (
      entities.some(
        (other) =>
          other.locator === `file://${destination}` &&
          !matches.some((match) => match.entity_id === other.id)
      )
    )
      throw new Error('Catalog relocation destination belongs to another entity.');
  }
  const now = Date.now();
  const events: unknown[] = [];
  const nextEntities = [...entities];
  const nextFiles = files.map((file) => {
    if (!matches.includes(file)) return file;
    const path = rebasePath(file.path, input.oldPath, input.newPath);
    const relativePath = input.workspaceRoot
      ? pathRelativeToBoundary(path, input.workspaceRoot)
      : null;
    const index = nextEntities.findIndex((entity) => entity.id === file.entity_id);
    const entity = nextEntities[index];
    if (entity?.locator === `file://${file.path}`) {
      const metadata = JSON.parse(entity.metadata ?? '{}') as Record<string, unknown>;
      const placement = metadata.placement as Record<string, unknown> | undefined;
      const oldName = file.path.split('/').pop();
      nextEntities[index] = {
        ...entity,
        locator: `file://${path}`,
        updated_at: now,
        name: entity.name === oldName ? path.split('/').pop()! : entity.name,
        metadata: JSON.stringify({
          ...metadata,
          ...(placement?.kind === 'file' && placement.relativePath === file.relative_path
            ? { placement: { ...placement, relativePath } }
            : {}),
          path,
          previousPath: file.path,
        }),
      };
    }
    events.push({
      id: crypto.randomUUID(),
      entity_id: file.entity_id,
      event_type: 'path_moved',
      actor: input.actor ?? 'user',
      summary: 'Catalog file binding moved',
      payload: JSON.stringify({ oldPath: file.path, newPath: path }),
      created_at: now,
    });
    return {
      ...file,
      path,
      relative_path: relativePath,
      file_kind:
        file.path === input.oldPath && input.targetFileKind
          ? input.targetFileKind
          : ['folder', 'waypoint-notebook', 'waypoint-design'].includes(file.file_kind) ||
              isSequencePackageFileKind(file.file_kind)
            ? file.file_kind
            : inferCatalogFileKind(path),
      last_seen_at: now,
      updated_at: now,
    };
  });
  storage.set('catalog_entity_files', nextFiles);
  storage.set('catalog_entities', nextEntities);
  storage.set('catalog_entity_events', [
    ...(storage.get('catalog_entity_events') ?? []),
    ...events,
  ]);
  return { updated: matches.length, missingOldPath: matches.length === 0 };
}

function registerCatalogEntity(
  storage: typeof mockStorage,
  input: CatalogEntityRegistrationRequest
): CatalogEntityRow {
  const workspace = input.workspaceRoot ? workspaceAtRoot(input.workspaceRoot) : undefined;
  if (input.workspaceRoot && !workspace)
    throw new Error('Catalog registration workspace owner is not registered.');
  const entities = rowsIn<CatalogEntityRow>('catalog_entities', storage);
  const row = planCatalogEntityRegistration(
    input,
    workspace?.id ?? null,
    entities,
    Date.now(),
    () => crypto.randomUUID(),
    workspaceScopeKey(workspace?.repo_uuid, workspace?.id)
  );
  storage.set('catalog_entities', [...entities.filter((entity) => entity.id !== row.id), row]);
  return row;
}

function bindCatalogEntityFile(
  storage: typeof mockStorage,
  input: CatalogFileBindingRequest
): CatalogFileBindingRow {
  const { entity, workspace } = findCatalogMemoryBindingOwner(input, (name) =>
    rowsIn<Record<string, unknown>>(name, storage)
  );
  const workspaceId = (workspace?.id as number | undefined) ?? null;
  if ((entity.workspace_id ?? null) !== workspaceId)
    throw new Error('Catalog file binding must use its entity workspace owner.');
  const plan = planCatalogMemoryFileBinding(
    input,
    workspaceId,
    rowsIn<CatalogFileBindingRow>('catalog_entity_files', storage),
    Date.now(),
    () => crypto.randomUUID()
  );
  const events = [...(storage.get('catalog_entity_events') ?? []), ...plan.events];
  storage.set('catalog_entity_files', plan.files);
  storage.set('catalog_entity_events', events);
  return plan.binding;
}

export const MockDialogModule = {
  open: async () => {
    console.log('[MockDialog] open() called - returning null');
    return null;
  },
  save: async () => {
    console.log('[MockDialog] save() called - returning null');
    return null;
  },
  message: async (msg: string) => {
    console.log('[MockDialog] message():', msg);
  },
  ask: async () => {
    console.log('[MockDialog] ask() called - returning true');
    return true;
  },
  confirm: async () => {
    console.log('[MockDialog] confirm() called - returning true');
    return true;
  },
};

const fileContents = new Map<string, string | Uint8Array>();
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { ignoreBOM: true });

function fileBytes(content: string | Uint8Array): Uint8Array {
  return typeof content === 'string' ? encoder.encode(content) : content;
}

interface VirtualEntry {
  name: string;
  isDirectory: boolean;
  isFile: boolean;
}
const VIRTUAL_FILE_TREE: Record<string, VirtualEntry[]> = {};

export function setMockFileContent(path: string, content: string | Uint8Array): void {
  fileContents.set(path, content);
}

export function getMockFileContent(path: string): string | null {
  const content = fileContents.get(path);
  return typeof content === 'string' ? content : null;
}

export function setFileTree(
  dirPath: string,
  entries: Array<{ name: string; isDirectory: boolean; content?: string | Uint8Array }>
): void {
  const normalized = dirPath.endsWith('/') ? dirPath.slice(0, -1) : dirPath;
  VIRTUAL_FILE_TREE[normalized] = entries.map((e) => ({
    name: e.name,
    isDirectory: e.isDirectory,
    isFile: !e.isDirectory,
  }));
  for (const entry of entries) {
    if (!entry.isDirectory && entry.content !== undefined) {
      const fullPath = `${normalized}/${entry.name}`;
      setMockFileContent(fullPath, entry.content);
    }
  }
  console.log(`[MockFs] setFileTree: ${normalized} → ${entries.length} entries`);
}

export function seedMockDirectoryFiles(
  dirPath: string,
  ...files: Array<[name: string, content: string | Uint8Array]>
): void {
  setFileTree(
    dirPath,
    files.map(([name, content]) => ({ name, isDirectory: false, content }))
  );
}

export function clearFileTree(): void {
  for (const key of Object.keys(VIRTUAL_FILE_TREE)) {
    delete VIRTUAL_FILE_TREE[key];
  }
}

let mockGitStatusPorcelain = '';

export function setMockGitStatusPorcelain(porcelain: string): void {
  mockGitStatusPorcelain = porcelain;
}

export function getMockGitStatusPorcelain(): string {
  return mockGitStatusPorcelain;
}

export const MockFsModule = {
  readTextFile: async (path: string) => {
    console.log('[MockFs] readTextFile():', path);

    const content = fileContents.get(path);
    if (content !== undefined) {
      return typeof content === 'string' ? content : decoder.decode(content);
    }

    const injected =
      typeof window === 'undefined'
        ? undefined
        : (window as Window & { __E2E_INJECTED_FILES?: Record<string, unknown> })
            .__E2E_INJECTED_FILES;
    const injectedContent = injected?.[path];
    if (typeof injectedContent === 'string') {
      console.log('[MockFs] Returning E2E-injected content for:', path);
      return injectedContent;
    }

    if (path.includes('ecoli-mg1655-region.gb') || path.includes('variant1.fasta')) {
      console.log('[MockFs] Returning sample content for test file:', path);
      if (path.endsWith('.gb')) {
        return `LOCUS       Test_Plasmid    82000 bp    DNA     circular SYN 01-JAN-2023
DEFINITION  Test plasmid for E2E testing.
ACCESSION   .
VERSION     .
KEYWORDS    .
SOURCE      synthetic DNA construct
  ORGANISM  synthetic DNA construct
FEATURES             Location/Qualifiers
     CDS             1..1000
                     /label="Test_Gene"
                     /note="Test gene for E2E"
ORIGIN
        1 ${'atcgatcgat'.repeat(8200)}
//`;
      } else if (path.endsWith('.fasta') || path.endsWith('.fa')) {
        return `>Test_Sequence
${'ATCGATCGAT'.repeat(5000)}`;
      }
    }

    console.warn('[MockFs] No mock content for:', path);
    return '';
  },
  readTextFileSlice: async (path: string, maxBytes: number) => {
    const content = fileContents.get(path) ?? (await MockFsModule.readTextFile(path));
    const bytes = fileBytes(content).subarray(0, maxBytes);
    return { text: decoder.decode(bytes), bytesRead: bytes.byteLength };
  },
  readFile: async (path: string) => fileBytes(fileContents.get(path) ?? ''),
  readFileBounded: async (path: string, maxBytes: number) => {
    const bytes = await MockFsModule.readFile(path);
    if (bytes.byteLength > maxBytes) throw new Error(`File exceeds ${maxBytes} bytes`);
    return bytes;
  },
  sha256File: async (path: string) => {
    const bytes = await MockFsModule.readFile(path);
    return `sha256:${await sha256BufferHex(bytes)}`;
  },
  writeTextFile: async (path: string, contents: string) => {
    setMockFileContent(path, contents);
    console.log('[MockFs] writeTextFile():', path, `(${contents.length} chars)`);
  },
  writeFile: async (path: string, contents: Uint8Array) => {
    setMockFileContent(path, new Uint8Array(contents));
    console.log('[MockFs] writeFile():', path);
  },
  readDir: async (path: string) => {
    console.log('[MockFs] readDir():', path);

    const normalized = path.endsWith('/') ? path.slice(0, -1) : path;
    if (VIRTUAL_FILE_TREE[normalized]) {
      console.log('[MockFs] Returning virtual file tree for:', normalized);
      return VIRTUAL_FILE_TREE[normalized].map((e) => ({
        ...e,
        children: [],
      }));
    }

    if (path.includes('plasmid-variants') || path.includes('mock-assets')) {
      return [
        {
          name: 'ecoli-mg1655-region.gb',
          isDirectory: false,
          isFile: true,
          children: [],
        },
        {
          name: 'variant1.fasta',
          isDirectory: false,
          isFile: true,
          children: [],
        },
      ];
    }

    return [];
  },
  exists: async (path: string) => {
    console.log('[MockFs] exists():', path);

    const normalized = path.endsWith('/') ? path.slice(0, -1) : path;
    if (VIRTUAL_FILE_TREE[normalized]) {
      return true;
    }

    if (path.includes('.welcome-seen') || path.includes('.last-seen-version')) {
      console.log('[MockFs] exists → true (auto-dismiss welcome):', path);
      return true;
    }

    const injected =
      typeof window === 'undefined'
        ? undefined
        : (window as Window & { __E2E_INJECTED_FILES?: Record<string, unknown> })
            .__E2E_INJECTED_FILES;
    const prefix = `${normalized}/`;
    const hasNestedContent = [...fileContents.keys()].some(
      (key) => key === normalized || key.startsWith(prefix)
    );
    const exists = !!(
      hasNestedContent ||
      injected?.[path] ||
      path.includes('plasmid-variants') ||
      path.includes('ecoli-mg1655-region.gb') ||
      path.includes('variant1.fasta')
    );

    console.log('[MockFs] exists result:', exists);
    return exists;
  },
  mkdir: async (path: string) => {
    console.log('[MockFs] mkdir():', path);
  },
  rename: async (oldPath: string, newPath: string) => {
    console.log('[MockFs] rename():', oldPath, '->', newPath);
    if (oldPath === newPath) return;
    for (const [path, value] of [...fileContents]) {
      if (path === oldPath || path.startsWith(`${oldPath}/`)) {
        fileContents.delete(path);
        fileContents.set(newPath + path.slice(oldPath.length), value);
      }
    }
  },
  remove: async (path: string) => {
    console.log('[MockFs] remove():', path);
  },
  stat: async (path: string) => {
    console.log('[MockFs] stat():', path);
    const now = Date.now();

    const content = fileContents.get(path);
    if (content !== undefined) {
      return {
        size: fileBytes(content).byteLength,
        isFile: true,
        isDirectory: false,
        mtime: now,
        ctime: now,
      };
    }

    const normalized = path.endsWith('/') ? path.slice(0, -1) : path;
    if (VIRTUAL_FILE_TREE[normalized]) {
      return {
        size: 0,
        isFile: false,
        isDirectory: true,
        mtime: now,
        ctime: now,
      };
    }

    const lastSlash = normalized.lastIndexOf('/');
    if (lastSlash >= 0) {
      const parentDir = normalized.slice(0, lastSlash);
      const fileName = normalized.slice(lastSlash + 1);
      const parentEntries = VIRTUAL_FILE_TREE[parentDir];
      if (parentEntries) {
        const entry = parentEntries.find((e) => e.name === fileName);
        if (entry) {
          const content = fileContents.get(normalized);
          return {
            size: content === undefined ? 4096 : fileBytes(content).byteLength,
            isFile: entry.isFile,
            isDirectory: entry.isDirectory,
            mtime: now,
            ctime: now,
          };
        }
      }
    }

    console.warn('[MockFs] stat: no mock data for path, returning default:', path);
    return {
      size: 0,
      isFile: true,
      isDirectory: false,
      mtime: now,
      ctime: now,
    };
  },
};

export function isBrowserOnly(): boolean {
  return typeof window !== 'undefined' && !('electronAPI' in window);
}

export function clearMockData(): void {
  for (const [key] of mockStorage) {
    mockStorage.set(key, []);
  }
  setMockGitStatusPorcelain('');
  fileContents.clear();
  clearFileTree();
  console.log('[MockDB] Cleared all mock data');
}

export function seedMockData(table: string, data: unknown[]): void {
  mockStorage.set(table.toLowerCase(), data);
  console.log(`[MockDB] Seeded ${table} with ${data.length} rows`);
}

export function getMockData(table: string): unknown[] {
  return mockStorage.get(table.toLowerCase()) || [];
}
