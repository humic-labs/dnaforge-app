import type { WorkspaceSessionSnapshot } from '@waypoint/domain-services';
import { userEntityLabel } from '@waypoint/user-messages';
import { hostedWorkspaceRoot, parseHostedFsPath } from './paths';
import {
  normalizeWorkspaceTimestamp,
  type WorkspaceAccess,
  type WorkspaceOwnerDiscovery,
} from '../shared/workspace-access';
import { pathIsAtOrUnder, pathRelativeToBoundary, rebasePath } from '@waypoint/scientific-artifacts/shared/path-boundary';
import {
  findCatalogRelocationConflict,
  planCatalogFileRelocation,
} from '../shared/catalog-relocation';
import {
  catalogJsonObject,
  requireCatalogText,
  type CatalogEntityLinkInput,
  type CatalogEntityLinkRow,
  type CatalogEventInput,
  type CatalogEventRow,
  type CatalogEntityPresentationInput,
} from '../shared/catalog-associations';
import {
  parseCatalogEntityPresentation,
  planCatalogEntityPresentation,
} from '../shared/catalog-presentation';
import { FASTA_KIND_DECLARATION_EVENT } from '../shared/fasta-kind';
import {
  planCatalogEntityRegistration,
  type CatalogEntityRegistrationRequest,
  type CatalogEntityRow,
  type CatalogWorkspaceFileRegistrationRequest,
  type CatalogFileRebindRequest,
} from '../shared/catalog-registration';
import { parseCatalogFileBindingRequest } from '../shared/catalog-binding';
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
import { HostedCapabilityError } from './errors';
import {
  planCatalogMemoryFileBinding,
  type CatalogFileBindingRequest,
  type CatalogFileBindingRow,
} from '../shared/catalog-binding';
import { isAgentAttachmentManifest } from '../shared/agent-attachments';
import {
  validateTerminalReferenceProposals,
  type CommitChatTurnTerminalStateRequest,
  type CreateChatTurnWithUserMessageRequest,
  type CommitChatTurnTerminalStateResult,
} from '../shared/chat-turn-ipc';
import type { PrimerLegacyProjectionInput } from '../shared/primer-projection-ipc';
import {
  searchProjectedCatalogRows,
  type MountedCatalogSearchReader,
} from '../shared/workspace-search-catalog';
import {
  evaluateExpr,
  evaluateSelect,
  getRowValue,
  isSqlTruthy,
  parseSqlStatement,
  setRowValue,
  validateColumnScopedExpr,
  validateInsertValueExpr,
  type EvalScope,
  type InsertStmt,
  type QueryTableStore,
  type SqlRow,
  type SqlValue,
  type TableConstraintSpec,
} from './memory-sql';

export type { SqlRow, SqlValue } from './memory-sql';

export interface HostedMemoryDbSnapshot {
  tables: Array<[string, SqlRow[]]>;
  autoincrement: Array<[string, number]>;
}

export interface HostedMemoryCatalogSource {
  snapshot: WorkspaceSessionSnapshot;
  displayName?: string;
}

export interface HostedLimsTableSnapshot {
  readonly entities: readonly SqlRow[];
  readonly links: readonly SqlRow[];
  readonly schemas: readonly SqlRow[];
  readonly schemaRevisions: readonly SqlRow[];
}

export interface HostedLimsDatabasePort {
  syncLimsTables(snapshot: HostedLimsTableSnapshot, clearAll?: boolean): void;
  setBeforeLimsRead(hook: (() => void) | null): void;
}

const PRIMER_CATALOG_RESERVATION_PREFIX = 'primer_catalog_reservation:';

const AUTOINCREMENT_ID_TABLES = new Set([
  'workspaces',
  'sequences',
  'indexed_files',
  'graph_nodes',
  'graph_edges',
  'lims_event_sequence',
]);

const DEFAULT_TABLE_CONSTRAINTS: Readonly<Record<string, readonly TableConstraintSpec[]>> = {
  settings: [{ columns: ['key'], kind: 'primary' }],
  workspaces: [
    { columns: ['id'], kind: 'primary' },
    { columns: ['path'], kind: 'unique' },
  ],
  pages: [{ columns: ['id'], kind: 'primary' }],
  conversations: [{ columns: ['id'], kind: 'primary' }],
  messages: [{ columns: ['id'], kind: 'primary' }],
  chat_turns: [{ columns: ['id'], kind: 'primary' }],
  chat_composer_drafts: [{ columns: ['conversation_id'], kind: 'primary' }],
  chat_message_queue: [{ columns: ['id'], kind: 'primary' }],
  entity_references: [{ columns: ['id'], kind: 'primary' }],
  entity_reference_revisions: [{ columns: ['id'], kind: 'primary' }],
  message_references: [{ columns: ['message_id', 'reference_id'], kind: 'primary' }],
  message_attachments: [{ columns: ['message_id', 'attachment_id'], kind: 'primary' }],
  agent_structured_outputs: [{ columns: ['turn_id'], kind: 'primary' }],
  agent_capability_invocations: [{ columns: ['turn_id'], kind: 'primary' }],
  agent_provider_session_bindings: [{ columns: ['conversation_id'], kind: 'primary' }],
  conversation_lineage: [{ columns: ['conversation_id'], kind: 'primary' }],
  agent_sessions: [{ columns: ['id'], kind: 'primary' }],
  agent_trace_events: [{ columns: ['id'], kind: 'primary' }],
  agent_output_artifacts: [{ columns: ['id'], kind: 'primary' }],
  catalog_entities: [
    { columns: ['id'], kind: 'primary' },
    { columns: ['locator'], kind: 'unique' },
  ],
  catalog_entity_files: [
    { columns: ['id'], kind: 'primary' },
    { columns: ['path'], kind: 'unique' },
  ],
  catalog_entity_links: [{ columns: ['id'], kind: 'primary' }],
  catalog_entity_events: [{ columns: ['id'], kind: 'primary' }],
  catalog_provider_bindings: [{ columns: ['id'], kind: 'primary' }],
  catalog_workspace_placements: [{ columns: ['entity_id'], kind: 'primary' }],
  entity_projection_sources: [
    {
      columns: [
        'adapter_kind',
        'entity_id',
        'workspace_key',
        'relative_path',
        'projection_version',
      ],
      kind: 'primary',
    },
  ],
  primers: [
    { columns: ['id'], kind: 'primary' },
    { columns: ['catalog_number'], kind: 'unique' },
  ],
  primer_bindings: [
    { columns: ['id'], kind: 'primary' },
    { columns: ['primer_id', 'sequence_id', 'binding_start'], kind: 'unique' },
  ],
  sequences: [
    { columns: ['id'], kind: 'primary' },
    { columns: ['document_id'], kind: 'unique' },
  ],
  sequence_identity: [{ columns: ['document_id'], kind: 'primary' }],
  indexed_files: [{ columns: ['id'], kind: 'primary' }],
  lims_entity: [{ columns: ['id'], kind: 'primary' }],
  lims_link: [{ columns: ['id'], kind: 'primary' }],
  lims_schema: [{ columns: ['id'], kind: 'primary' }],
  lims_schema_revision: [{ columns: ['id'], kind: 'primary' }],
  lims_audit: [{ columns: ['id'], kind: 'primary' }],
  lims_event_sequence: [{ columns: ['id'], kind: 'primary' }],
};

const KNOWN_TABLE_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  workspaces: [
    'id',
    'name',
    'path',
    'repo_uuid',
    'access_mode',
    'created_at',
    'last_opened_at',
    'archived_at',
    'trashed_at',
  ],
  settings: ['key', 'value', 'updated_at'],
  conversations: [
    'id',
    'title',
    'title_locked',
    'workspace_path',
    'pinned',
    'provider',
    'model',
    'created_at',
    'updated_at',
  ],
  messages: [
    'id',
    'conversation_id',
    'turn_id',
    'role',
    'content',
    'tool_name',
    'tool_call_id',
    'created_at',
  ],
  chat_turns: [
    'id',
    'conversation_id',
    'route_kind',
    'host_id',
    'provider',
    'model',
    'transport',
    'authority_profile_id',
    'permission_mode',
    'route_snapshot_json',
    'status',
    'terminal_reason',
    'error',
    'started_at',
    'completed_at',
  ],
  chat_composer_drafts: ['conversation_id', 'draft_json'],
  chat_message_queue: ['id', 'conversation_id', 'payload'],
  pages: ['id', 'title', 'content', 'date', 'created_at', 'updated_at'],
  primers: [
    'id',
    'catalog_number',
    'name',
    'sequence',
    'length',
    'tm',
    'gc_percent',
    'origin',
    'origin_details',
    'status',
    'vendor',
    'order_date',
    'application',
    'scale',
    'purification',
    'modifications',
    'stock_location',
    'concentration',
    'notes',
    'workspace_id',
    'created_at',
    'updated_at',
  ],
  primer_bindings: [
    'id',
    'primer_id',
    'sequence_id',
    'binding_start',
    'binding_end',
    'strand',
    'source',
    'created_at',
    'updated_at',
  ],
  catalog_entities: [
    'id',
    'type',
    'name',
    'locator',
    'storage_type',
    'status',
    'workspace_id',
    'metadata',
    'created_at',
    'updated_at',
  ],
  catalog_entity_files: [
    'id',
    'entity_id',
    'workspace_id',
    'path',
    'relative_path',
    'file_kind',
    'status',
    'content_hash',
    'object_uuid',
    'size_bytes',
    'modified_at',
    'created_at',
    'updated_at',
  ],
  entity_projection_sources: [
    'adapter_kind',
    'entity_id',
    'workspace_key',
    'relative_path',
    'projection_version',
    'synchronized_fingerprint',
    'synchronized_at',
  ],
  sequence_identity: ['document_id', 'path', 'updated_at'],
};

const LIMS_TABLE_NAMES = new Set([
  'lims_entity',
  'lims_link',
  'lims_schema',
  'lims_schema_revision',
]);

function cloneSqlValue(value: SqlValue): SqlValue {
  return value instanceof Uint8Array ? value.slice() : value;
}

function cloneRow(row: SqlRow): SqlRow {
  const next: SqlRow = {};
  for (const [key, value] of Object.entries(row)) {
    next[key] = cloneSqlValue(value);
  }
  return next;
}

function uniqueValueKey(value: SqlValue): string {
  if (typeof value === 'number') return `n:${value}`;
  if (typeof value === 'boolean') return `n:${value ? 1 : 0}`;
  if (typeof value === 'string') return `s:${value}`;
  if (value instanceof Uint8Array) return `b:${Array.from(value).join(',')}`;
  return 'null';
}

function constraintTupleKey(row: SqlRow, columns: readonly string[]): string | null {
  const parts: string[] = [];
  for (const col of columns) {
    const val = getRowValue(row, col);
    if (val === null || val === undefined) return null;
    parts.push(uniqueValueKey(val));
  }
  return JSON.stringify(parts);
}

function sameColumns(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((col, index) => col.toLowerCase() === b[index].toLowerCase());
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

export function createHostedMemoryDb(
  initial?: HostedMemoryDbSnapshot,
  options: { getCatalogSource?: () => HostedMemoryCatalogSource | null } = {}
) {
  const tables = new Map<string, SqlRow[]>(
    initial?.tables.map(([name, rows]) => [name.toLowerCase(), rows.map(cloneRow)])
  );
  const autoincrement = new Map<string, number>(initial?.autoincrement);
  const dynamicConstraints = new Map<string, TableConstraintSpec[]>();
  const singleColumnIndexes = new Map<string, Map<string, Map<string, SqlRow>>>();
  const managedLimsIds: Record<string, Set<unknown>> = {
    lims_entity: new Set(),
    lims_link: new Set(),
    lims_schema: new Set(),
    lims_schema_revision: new Set(),
  };
  let beforeLimsRead: (() => void) | null = null;
  let txTail: Promise<void> = Promise.resolve();

  async function runSerialized<T>(work: () => Promise<T>): Promise<T> {
    const previous = txTail;
    let release!: () => void;
    txTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await work();
    } finally {
      release();
    }
  }

  function tableKey(name: string): string {
    return name.replace(/["'`[\]]/gu, '').replace(/.*\./u, '').toLowerCase();
  }

  function invalidateTableIndexes(name: string): void {
    singleColumnIndexes.delete(tableKey(name));
  }

  function invalidateAllIndexes(): void {
    singleColumnIndexes.clear();
  }

  function constraintsFor(name: string): readonly TableConstraintSpec[] {
    const key = tableKey(name);
    const base = DEFAULT_TABLE_CONSTRAINTS[key] ?? [];
    const extra = dynamicConstraints.get(key) ?? [];
    if (extra.length === 0) return base;
    const merged: TableConstraintSpec[] = [...base];
    for (const candidate of extra) {
      if (!merged.some((existing) => sameColumns(existing.columns, candidate.columns))) {
        merged.push(candidate);
      }
    }
    return merged;
  }

  function table(name: string): SqlRow[] {
    const key = tableKey(name);
    const existing = tables.get(key);
    if (existing) return existing;
    const created: SqlRow[] = [];
    tables.set(key, created);
    return created;
  }

  function flushLimsBeforeRead(tableName?: string): void {
    if (!beforeLimsRead) return;
    if (tableName === undefined || LIMS_TABLE_NAMES.has(tableKey(tableName))) {
      beforeLimsRead();
    }
  }

  function getOrBuildSingleColumnIndex(
    name: string,
    column: string
  ): Map<string, SqlRow> | undefined {
    const key = tableKey(name);
    const colLower = column.toLowerCase();
    const isIndexed = constraintsFor(key).some(
      (constraint) =>
        constraint.columns.length === 1 && constraint.columns[0].toLowerCase() === colLower
    );
    if (!isIndexed) return undefined;
    let perTable = singleColumnIndexes.get(key);
    if (!perTable) {
      perTable = new Map();
      singleColumnIndexes.set(key, perTable);
    }
    let index = perTable.get(colLower);
    if (!index) {
      index = new Map();
      for (const row of table(key)) {
        const value = getRowValue(row, colLower);
        if (value === null || value === undefined) continue;
        index.set(uniqueValueKey(value), row);
      }
      perTable.set(colLower, index);
    }
    return index;
  }

  const queryStore: QueryTableStore = {
    getRows(name: string): readonly SqlRow[] {
      flushLimsBeforeRead(name);
      return table(name);
    },
    lookupUnique(name: string, column: string, value: SqlValue): readonly SqlRow[] | undefined {
      flushLimsBeforeRead(name);
      const index = getOrBuildSingleColumnIndex(name, column);
      if (!index) return undefined;
      const found = index.get(uniqueValueKey(value));
      return found ? [found] : [];
    },
  };

  function nextRowid(name: string): number {
    const key = tableKey(name);
    const next = (autoincrement.get(key) ?? 0) + 1;
    autoincrement.set(key, next);
    return next;
  }

  function assertTableConstraints(tableName: string, rows: readonly SqlRow[]): void {
    const key = tableKey(tableName);
    const constraints = constraintsFor(key);
    for (const constraint of constraints) {
      const seen = new Set<string>();
      for (const row of rows) {
        const tuple = constraintTupleKey(row, constraint.columns);
        if (tuple === null) continue;
        if (seen.has(tuple)) {
          throw new Error(`UNIQUE constraint failed: ${key}.${constraint.columns.join(', ')}`);
        }
        seen.add(tuple);
      }
    }
  }

  function findConflictingRowByColumns(
    rows: readonly SqlRow[],
    proposed: SqlRow,
    columns: readonly string[],
    exclude?: SqlRow
  ): SqlRow | undefined {
    const tuple = constraintTupleKey(proposed, columns);
    if (tuple === null) return undefined;
    return rows.find(
      (existing) => existing !== exclude && constraintTupleKey(existing, columns) === tuple
    );
  }

  function findFirstTableConstraintViolation(
    tableName: string,
    rows: readonly SqlRow[],
    proposed: SqlRow,
    exclude?: SqlRow
  ): { constraint: TableConstraintSpec; existing: SqlRow } | undefined {
    for (const constraint of constraintsFor(tableName)) {
      const existing = findConflictingRowByColumns(rows, proposed, constraint.columns, exclude);
      if (existing) return { constraint, existing };
    }
    return undefined;
  }

  function findAllTableConstraintConflicts(
    tableName: string,
    rows: readonly SqlRow[],
    proposed: SqlRow,
    fallbackColumns?: readonly string[]
  ): SqlRow[] {
    const constraints = constraintsFor(tableName);
    const effective =
      constraints.length > 0
        ? constraints
        : fallbackColumns && fallbackColumns.length > 0
          ? [{ columns: fallbackColumns, kind: 'unique' as const }]
          : [];
    const matched = new Set<SqlRow>();
    for (const constraint of effective) {
      const existing = findConflictingRowByColumns(rows, proposed, constraint.columns);
      if (existing) matched.add(existing);
    }
    return [...matched];
  }

  function allowedColumnsForTable(
    tableName: string,
    extraColumns: readonly string[] = []
  ): Set<string> {
    const key = tableKey(tableName);
    const allowed = new Set<string>();
    for (const col of KNOWN_TABLE_COLUMNS[key] ?? []) allowed.add(col.toLowerCase());
    for (const col of extraColumns) allowed.add(col.toLowerCase());
    for (const constraint of constraintsFor(key)) {
      for (const col of constraint.columns) allowed.add(col.toLowerCase());
    }
    for (const row of table(key)) {
      for (const col of Object.keys(row)) allowed.add(col.toLowerCase());
    }
    return allowed;
  }

  async function withTransactionRaw<T>(work: () => Promise<T>): Promise<T> {
    const tableSnapshot = new Map(
      [...tables].map(([name, rows]) => [name, rows.map(cloneRow)] as const)
    );
    const autoincrementSnapshot = new Map(autoincrement);
    const dynamicConstraintSnapshot = new Map(
      [...dynamicConstraints].map(([name, list]) => [name, [...list]] as const)
    );
    try {
      return await work();
    } catch (error) {
      tables.clear();
      for (const [name, rows] of tableSnapshot) tables.set(name, rows);
      autoincrement.clear();
      for (const [name, value] of autoincrementSnapshot) autoincrement.set(name, value);
      dynamicConstraints.clear();
      for (const [name, list] of dynamicConstraintSnapshot) dynamicConstraints.set(name, [...list]);
      invalidateAllIndexes();
      throw error;
    }
  }

  async function withTransaction<T>(work: () => Promise<T>): Promise<T> {
    return runSerialized(() => withTransactionRaw(work));
  }

  function executeInsertRaw(
    stmt: InsertStmt,
    params: readonly SqlValue[]
  ): { changes: number; lastInsertRowid: number } {
    const key = tableKey(stmt.table);
    if (key === 'entity_references' || key === 'entity_reference_revisions') {
      throw new HostedCapabilityError('db.reference-authority.native-command');
    }
    if (stmt.source.kind === 'values') {
      for (const valueRow of stmt.source.rows) {
        if (valueRow.length !== stmt.columns.length) {
          throw new HostedCapabilityError('db.insert-value-count');
        }
        for (const expr of valueRow) {
          validateInsertValueExpr(expr);
        }
      }
    }
    const allowedTables = new Set(['excluded', key]);
    const allowedCols = allowedColumnsForTable(key, stmt.columns);
    if (stmt.onConflict?.action.kind === 'update') {
      for (const assignment of stmt.onConflict.action.assignments) {
        validateColumnScopedExpr(
          assignment.value,
          allowedTables,
          allowedCols,
          'db.upsert-expression'
        );
      }
      if (stmt.onConflict.action.where) {
        validateColumnScopedExpr(
          stmt.onConflict.action.where,
          allowedTables,
          allowedCols,
          'db.upsert-where'
        );
      }
    }

    const incomingRows: SqlRow[] = [];
    if (stmt.source.kind === 'values') {
      for (const valueRow of stmt.source.rows) {
        const row: SqlRow = {};
        stmt.columns.forEach((col, index) => {
          row[col] = evaluateExpr(valueRow[index], { sources: [] }, { store: queryStore, params });
        });
        incomingRows.push(row);
      }
    } else {
      const selected = evaluateSelect(stmt.source.query, queryStore, params);
      for (const selectedRow of selected) {
        const selectedKeys = Object.keys(selectedRow);
        if (selectedKeys.length !== stmt.columns.length) {
          throw new HostedCapabilityError('db.insert-value-count');
        }
        const row: SqlRow = {};
        stmt.columns.forEach((col, index) => {
          row[col] = selectedRow[selectedKeys[index]] ?? null;
        });
        incomingRows.push(row);
      }
    }

    const rows = table(key);
    let totalChanges = 0;
    let lastInsertRowid = 0;
    const explicitIdColumn = stmt.columns.some((col) => col.toLowerCase() === 'id');
    const autoAssignId = AUTOINCREMENT_ID_TABLES.has(key) || explicitIdColumn;

    for (const row of incomingRows) {
      if (key === 'conversations' && getRowValue(row, 'title_locked') === undefined) {
        row.title_locked = 0;
      }
      const hasExplicitId = getRowValue(row, 'id') != null;

      if (stmt.onConflict) {
        const targetCols =
          stmt.onConflict.columns.length > 0
            ? stmt.onConflict.columns
            : (constraintsFor(key)[0]?.columns ?? [stmt.columns[0]]);
        const conflictRow = findConflictingRowByColumns(rows, row, targetCols);
        if (conflictRow) {
          if (stmt.onConflict.action.kind === 'nothing') {
            lastInsertRowid = Number(getRowValue(conflictRow, 'id') ?? 0);
            continue;
          }
          const evalScope: EvalScope = {
            sources: [
              { alias: 'excluded', row },
              { alias: key, tableName: key, row: conflictRow },
            ],
          };
          if (
            stmt.onConflict.action.where &&
            !isSqlTruthy(
              evaluateExpr(stmt.onConflict.action.where, evalScope, { store: queryStore, params })
            )
          ) {
            continue;
          }
          const replacement = cloneRow(conflictRow);
          for (const assignment of stmt.onConflict.action.assignments) {
            const value = evaluateExpr(assignment.value, evalScope, { store: queryStore, params });
            setRowValue(replacement, assignment.column, value);
          }
          const violation = findFirstTableConstraintViolation(key, rows, replacement, conflictRow);
          if (violation) {
            throw new Error(
              `UNIQUE constraint failed: ${key}.${violation.constraint.columns.join(', ')}`
            );
          }
          Object.assign(conflictRow, replacement);
          invalidateTableIndexes(key);
          totalChanges += 1;
          lastInsertRowid = Number(getRowValue(conflictRow, 'id') ?? 0);
          continue;
        }
        const otherViolation = findFirstTableConstraintViolation(key, rows, row);
        if (otherViolation) {
          throw new Error(
            `UNIQUE constraint failed: ${key}.${otherViolation.constraint.columns.join(', ')}`
          );
        }
      } else if (stmt.orMode === 'IGNORE') {
        const conflicts = findAllTableConstraintConflicts(key, rows, row, [stmt.columns[0]]);
        if (conflicts.length > 0) {
          lastInsertRowid = Number(getRowValue(conflicts[0], 'id') ?? 0);
          continue;
        }
      } else if (stmt.orMode === 'REPLACE') {
        const conflicts = findAllTableConstraintConflicts(key, rows, row, [stmt.columns[0]]);
        if (conflicts.length > 0) {
          const primaryTarget = conflicts[0];
          const conflictSet = new Set(conflicts);
          const replacement = cloneRow(primaryTarget);
          for (const col of stmt.columns) {
            setRowValue(replacement, col, row[col] ?? null);
          }
          if (autoAssignId && getRowValue(replacement, 'id') == null) {
            replacement.id = nextRowid(key);
          }
          const proposedTable = rows
            .filter((item) => item === primaryTarget || !conflictSet.has(item))
            .map((item) => (item === primaryTarget ? replacement : item));
          assertTableConstraints(key, proposedTable);
          tables.set(key, proposedTable);
          invalidateTableIndexes(key);
          totalChanges += 1;
          lastInsertRowid = Number(getRowValue(replacement, 'id') ?? 0);
          continue;
        }
      } else {
        const violation = findFirstTableConstraintViolation(key, rows, row);
        if (violation) {
          throw new Error(
            `UNIQUE constraint failed: ${key}.${violation.constraint.columns.join(', ')}`
          );
        }
      }

      if (hasExplicitId) {
        const insertedId = getRowValue(row, 'id');
        if (typeof insertedId === 'number' && Number.isFinite(insertedId)) {
          autoincrement.set(key, Math.max(autoincrement.get(key) ?? 0, insertedId));
        }
      } else if (autoAssignId) {
        row.id = nextRowid(key);
      }

      rows.push(row);
      invalidateTableIndexes(key);
      totalChanges += 1;
      const numericId = getRowValue(row, 'id');
      lastInsertRowid = typeof numericId === 'number' ? numericId : rows.length;
    }

    return { changes: totalChanges, lastInsertRowid };
  }

  function executeRaw(
    sql: string,
    params: readonly SqlValue[] = []
  ): { changes: number; lastInsertRowid: number } {
    const stmt = parseSqlStatement(sql);
    if (stmt.kind === 'insert') {
      return executeInsertRaw(stmt, params);
    }
    if (stmt.kind === 'delete') {
      const key = tableKey(stmt.table);
      if (key === 'entity_references' || key === 'entity_reference_revisions') {
        throw new HostedCapabilityError('db.reference-authority.native-command');
      }
      const alias = stmt.alias ?? key;
      const rows = table(key);
      const next = stmt.where
        ? rows.filter(
            (row) =>
              !isSqlTruthy(
                evaluateExpr(
                  stmt.where!,
                  { sources: [{ alias, tableName: key, row }] },
                  { store: queryStore, params }
                )
              )
          )
        : [];
      const changes = rows.length - next.length;
      if (changes > 0) {
        tables.set(key, next);
        invalidateTableIndexes(key);
      }
      return { changes, lastInsertRowid: 0 };
    }
    if (stmt.kind === 'update') {
      const key = tableKey(stmt.table);
      if (key === 'entity_references' || key === 'entity_reference_revisions') {
        throw new HostedCapabilityError('db.reference-authority.native-command');
      }
      const alias = stmt.alias ?? key;
      const allowedTables = new Set([key, alias.toLowerCase()]);
      const allowedCols = allowedColumnsForTable(
        key,
        stmt.assignments.map((item) => item.column)
      );
      for (const assignment of stmt.assignments) {
        validateColumnScopedExpr(
          assignment.value,
          allowedTables,
          allowedCols,
          'db.update-expression'
        );
      }
      const rows = table(key);
      const targetIndexes: number[] = [];
      for (let i = 0; i < rows.length; i += 1) {
        const row = rows[i];
        if (
          !stmt.where ||
          isSqlTruthy(
            evaluateExpr(
              stmt.where,
              { sources: [{ alias, tableName: key, row }] },
              { store: queryStore, params }
            )
          )
        ) {
          targetIndexes.push(i);
        }
      }
      if (targetIndexes.length === 0) return { changes: 0, lastInsertRowid: 0 };
      const targetSet = new Set(targetIndexes);
      const proposedRows = rows.map((row, index) => {
        if (!targetSet.has(index)) return row;
        const next = cloneRow(row);
        const scope: EvalScope = { sources: [{ alias, tableName: key, row }] };
        for (const assignment of stmt.assignments) {
          const value = evaluateExpr(assignment.value, scope, { store: queryStore, params });
          setRowValue(next, assignment.column, value);
        }
        return next;
      });
      assertTableConstraints(key, proposedRows);
      for (const index of targetIndexes) {
        rows[index] = proposedRows[index];
      }
      invalidateTableIndexes(key);
      return { changes: targetIndexes.length, lastInsertRowid: 0 };
    }
    if (stmt.kind === 'create') {
      if (stmt.tableName && stmt.constraints.length > 0) {
        const key = tableKey(stmt.tableName);
        const list = dynamicConstraints.get(key) ?? [];
        for (const constraint of stmt.constraints) {
          if (!list.some((existing) => sameColumns(existing.columns, constraint.columns))) {
            list.push(constraint);
          }
        }
        dynamicConstraints.set(key, list);
        invalidateTableIndexes(key);
      }
      return { changes: 0, lastInsertRowid: 0 };
    }
    throw new HostedCapabilityError(`db.execute:${sql.slice(0, 80)}`);
  }

  function selectRaw<T = SqlRow[]>(sql: string, params: readonly SqlValue[] = []): T {
    const stmt = parseSqlStatement(sql);
    if (stmt.kind !== 'select') {
      throw new HostedCapabilityError(`db.select:${sql.slice(0, 80)}`);
    }
    return evaluateSelect(stmt, queryStore, params).map(cloneRow) as T;
  }

  function syncLimsTables(snapshot: HostedLimsTableSnapshot, clearAll = false): void {
    const entries: Array<[keyof typeof managedLimsIds, readonly SqlRow[]]> = [
      ['lims_entity', snapshot.entities],
      ['lims_link', snapshot.links],
      ['lims_schema', snapshot.schemas],
      ['lims_schema_revision', snapshot.schemaRevisions],
    ];
    for (const [tableName, nextRows] of entries) {
      if (clearAll) {
        tables.set(tableName, []);
        managedLimsIds[tableName].clear();
        invalidateTableIndexes(tableName);
        continue;
      }
      const nextIds = new Set(nextRows.map((row) => row.id));
      const preserved = table(tableName).filter(
        (row) => !managedLimsIds[tableName].has(row.id) && !nextIds.has(row.id)
      );
      tables.set(tableName, [...preserved, ...nextRows.map(cloneRow)]);
      managedLimsIds[tableName] = nextIds;
      invalidateTableIndexes(tableName);
    }
  }

  function catalogSource(root: string): {
    workspaceId: string;
    source: HostedMemoryCatalogSource | null;
  } {
    const parsed = typeof root === 'string' ? parseHostedFsPath(root) : null;
    if (
      !parsed?.workspaceId ||
      parsed.relativePath !== '' ||
      hostedWorkspaceRoot(parsed.workspaceId) !== root
    )
      throw new Error('Hosted catalog discovery requires a canonical hosted workspace root.');
    const source = options.getCatalogSource?.() ?? null;
    if (options.getCatalogSource && source?.snapshot.workspaceId !== parsed.workspaceId)
      throw new Error('Hosted catalog discovery must use the active hydrated workspace source.');
    return { workspaceId: parsed.workspaceId, source };
  }

  function requireHostedCatalogPath(root: string, path: string, rootFolder = false): void {
    if (rootFolder && path === root) {
      catalogSource(root);
      return;
    }
    const relativePath = pathRelativeToBoundary(path, root);
    if (
      !relativePath ||
      path !== `${root}/${relativePath}` ||
      relativePath.split('/').some((part) => part === '.' || part === '..')
    )
      throw new Error('Hosted catalog file must remain inside its exact workspace owner.');
    const { source } = catalogSource(root);
    if (
      source &&
      !source.snapshot.files.some(
        (file) => file.path === relativePath || file.path.startsWith(`${relativePath}/`)
      )
    )
      throw new Error('Hosted catalog file is absent from its hydrated workspace source.');
  }

  function ensureHostedWorkspaceOwner(
    root: string,
    access?: WorkspaceAccess,
    discovery?: WorkspaceOwnerDiscovery
  ): number {
    const { workspaceId, source } = catalogSource(root);
    if (access !== undefined && access !== 'writable' && access !== 'reference')
      throw new Error('Hosted workspace access classification is invalid.');
    if (
      discovery !== undefined &&
      (!discovery ||
        typeof discovery !== 'object' ||
        Array.isArray(discovery) ||
        Object.keys(discovery).some((key) => !['name', 'recordOpen'].includes(key)) ||
        (discovery.name !== undefined &&
          (typeof discovery.name !== 'string' ||
            !discovery.name.trim() ||
            discovery.name.includes('\0'))) ||
        (discovery.recordOpen !== undefined && typeof discovery.recordOpen !== 'boolean'))
    )
      throw new Error('Hosted workspace discovery metadata is invalid.');
    const rows = table('workspaces');
    const matches = rows.filter((row) => row.path === root);
    if (matches.length > 1) throw new Error('Hosted workspace owner identity is ambiguous.');
    const existing = matches[0];
    if (existing) {
      if (existing.repo_uuid != null && existing.repo_uuid !== workspaceId)
        throw new Error('Hosted workspace root belongs to another source identity.');
      if (discovery?.recordOpen && (existing.archived_at != null || existing.trashed_at != null))
        throw new Error('Restore the owning hosted project before opening it.');
      if (access === 'writable' && existing.access_mode === 'reference')
        throw new Error('A reference workspace cannot acquire write authority through discovery.');
      for (const field of ['created_at', 'last_opened_at', 'archived_at', 'trashed_at']) {
        const value = existing[field];
        if (typeof value === 'number') existing[field] = normalizeWorkspaceTimestamp(value);
      }
      existing.repo_uuid = workspaceId;
      if (source?.displayName?.trim())
        existing.name = userEntityLabel(source.displayName, 'project.untitled');
      existing.access_mode =
        access === 'reference' ? 'reference' : (existing.access_mode ?? 'writable');
      if (discovery?.recordOpen) existing.last_opened_at = Date.now();
      invalidateTableIndexes('workspaces');
      return Number(existing.id);
    }
    const now = Date.now();
    const id = nextRowid('workspaces');
    rows.push({
      id,
      name: source?.displayName ?? discovery?.name?.trim() ?? 'Hosted project',
      path: root,
      repo_uuid: workspaceId,
      access_mode: access ?? 'writable',
      created_at: now,
      last_opened_at: discovery?.recordOpen ? now : null,
      archived_at: null,
      trashed_at: null,
    });
    invalidateTableIndexes('workspaces');
    return id;
  }

  function planHostedCatalogEntity(input: CatalogEntityRegistrationRequest): CatalogEntityRow {
    if (!input.workspaceRoot)
      throw new Error('Hosted catalog identity requires its hydrated workspace owner.');
    const workspaceId = ensureHostedWorkspaceOwner(input.workspaceRoot);
    const { workspaceId: scope } = catalogSource(input.workspaceRoot);
    const rows = table('catalog_entities') as unknown as CatalogEntityRow[];
    return planCatalogEntityRegistration(
      input,
      workspaceId,
      rows.filter((row) => row.id === input.id || row.locator === input.locator),
      Date.now(),
      () => crypto.randomUUID(),
      scope
    );
  }

  function publishCatalogEntity(row: CatalogEntityRow): void {
    const rows = table('catalog_entities');
    const existing = rows.find((entity) => entity.id === row.id);
    if (existing) Object.assign(existing, row);
    else rows.push({ ...row });
    invalidateTableIndexes('catalog_entities');
  }

  function requireActiveCatalogEntity(id: string): SqlRow {
    requireCatalogText(id, 'entity identity');
    const entity = table('catalog_entities').find((row) => row.id === id);
    if (!entity) throw new Error('Hosted catalog entity does not exist.');
    if (entity.status !== 'active') throw new Error('Hosted catalog entity is inactive.');
    const workspace = table('workspaces').find((row) => row.id === entity.workspace_id);
    if (
      !workspace ||
      typeof workspace.path !== 'string' ||
      workspace.archived_at != null ||
      workspace.trashed_at != null
    )
      throw new Error('Hosted catalog entity has no active workspace owner.');
    if (ensureHostedWorkspaceOwner(workspace.path) !== entity.workspace_id)
      throw new Error('Hosted catalog entity has a conflicting workspace owner.');
    return entity;
  }

  function createEntityReferenceRaw(row: ChatEntityReferenceIpcRow): ChatEntityReferenceIpcRow {
    validatePreparedEntityReferenceRow(row);
    if (row.entity_type === 'primer')
      throw new HostedCapabilityError('db.createEntityReference.canonical-primer');
    const rows = table('entity_references');
    assertEntityReferenceMolecularTarget(
      row,
      (id) => (rows.find((candidate) => candidate.id === id) as unknown as ChatEntityReferenceIpcRow) ?? null
    );
    const existing = rows.find((item) => item.id === row.id) as unknown as
      | ChatEntityReferenceIpcRow
      | undefined;
    if (existing) {
      if (!sameEntityReferenceContent(existing, row))
        throw new Error(
          'The entity reference ID already belongs to another immutable target or content.'
        );
      return { ...existing };
    }
    rows.push({ ...row });
    invalidateTableIndexes('entity_references');
    return { ...row };
  }

  const readMountedCatalogSearchRows: MountedCatalogSearchReader = async (request) =>
    runSerialized(async () => {
      flushLimsBeforeRead();
      const source = options.getCatalogSource?.();
      if (!source) return [];
      const root = hostedWorkspaceRoot(source.snapshot.workspaceId);
      if (!request.workspaceRoots.includes(root)) return [];
      const workspace = table('workspaces').find(
        (row) => row.path === root && row.archived_at == null && row.trashed_at == null
      );
      if (!workspace) return [];
      const currentFiles = new Map<unknown, SqlRow>();
      for (const file of table('catalog_entity_files')) {
        if (file.workspace_id !== workspace.id || file.status !== 'current') continue;
        const first = currentFiles.get(file.entity_id);
        if (!first || String(file.id) < String(first.id)) currentFiles.set(file.entity_id, file);
      }
      const registry = new Map(table('lims_entity').map((row) => [row.id, row]));
      const revisions = new Map(table('lims_schema_revision').map((row) => [row.id, row]));
      const schemas = new Map(table('lims_schema').map((row) => [row.id, row]));
      const iconKinds = new Map(table('lims_entity').map((entity) => [entity.id, entity.kind]));
      const pages = new Set(table('pages').map((page) => page.id));
      const rows = table('catalog_entities').flatMap((row) => {
        if (
          row.workspace_id !== workspace.id ||
          row.status !== 'active' ||
          typeof row.id !== 'string' ||
          typeof row.type !== 'string' ||
          typeof row.name !== 'string'
        )
          return [];
        const entity = registry.get(row.id);
        const revision = entity ? revisions.get(entity.schema_revision_id) : undefined;
        const schema = entity ? schemas.get(revision?.schema_id ?? entity.schema_id) : undefined;
        const file = currentFiles.get(row.id);
        return [
          {
            entity_id: row.id,
            entity_type: row.type,
            registry_kind: typeof entity?.kind === 'string' ? entity.kind : null,
            schema_id: typeof schema?.id === 'string' ? schema.id : null,
            schema_name: typeof schema?.name === 'string' ? schema.name : null,
            schema_label: typeof schema?.display_name === 'string' ? schema.display_name : null,
            schema_builtin: typeof schema?.builtin === 'number' ? schema.builtin : null,
            file_kind: typeof file?.file_kind === 'string' ? file.file_kind : null,
            name: row.name,
            storage_type: String(row.storage_type ?? ''),
            metadata: typeof row.metadata === 'string' ? row.metadata : null,
            icon_kind:
              typeof iconKinds.get(row.id) === 'string' ? String(iconKinds.get(row.id)) : null,
            icon_path: typeof file?.path === 'string' ? file.path : null,
            workspace_root: root,
            workspace_name: String(workspace.name ?? ''),
            updated_at: Number(row.updated_at ?? 0),
            locator: String(row.locator ?? ''),
            hasCurrentFile: currentFiles.has(row.id),
            hasNotebookPage: pages.has(row.id),
          },
        ];
      });
      return searchProjectedCatalogRows(rows, request);
    });

  function settingValueRaw(key: string): string | undefined {
    const rows = selectRaw<Array<{ value: string }>>(
      `SELECT value FROM settings WHERE key = ?`,
      [key]
    );
    return rows[0]?.value;
  }

  const database = {
    async rebindCatalogFiles(input: CatalogFileRebindRequest) {
      return runSerialized(async () => {
        if (
          !input ||
          typeof input.oldPath !== 'string' ||
          !input.oldPath ||
          typeof input.newPath !== 'string' ||
          !input.newPath ||
          !input.workspaceRoot
        )
          throw new Error('Catalog relocation paths are invalid.');
        const root = input.workspaceRoot;
        const { source } = catalogSource(root);
        if (!source)
          throw new Error('Hosted catalog relocation requires its hydrated workspace source.');
        const workspaceId = ensureHostedWorkspaceOwner(root);
        const workspace = table('workspaces').find((row) => row.id === workspaceId);
        if (workspace?.access_mode !== 'writable')
          throw new Error('Catalog relocation workspace is read-only.');
        if (!pathIsAtOrUnder(input.oldPath, root) || !pathIsAtOrUnder(input.newPath, root))
          throw new Error('Catalog relocation must remain inside its workspace owner.');
        if (input.oldPath === input.newPath) return { updated: 0, missingOldPath: false };
        const files = table('catalog_entity_files') as unknown as CatalogFileBindingRow[];
        const entities = table('catalog_entities') as unknown as CatalogEntityRow[];
        const movers = files.filter((file) => pathIsAtOrUnder(file.path, input.oldPath));
        if (
          findCatalogRelocationConflict(
            files,
            (locator) => entities.find((entity) => entity.locator === locator),
            input.oldPath,
            input.newPath
          )
        )
          throw new Error('Catalog relocation destination belongs to another entity.');
        const now = Date.now();
        const planned = movers.map((file) => {
          const entity = requireActiveCatalogEntity(file.entity_id);
          if (entity.workspace_id !== workspaceId || file.workspace_id !== workspaceId)
            throw new Error('Catalog relocation must use the exact entity workspace owner.');
          const path = rebasePath(file.path, input.oldPath, input.newPath);
          requireHostedCatalogPath(root, path);
          const relativePath = pathRelativeToBoundary(path, root);
          const sourceFile = source.snapshot.files.find(
            (candidate) => candidate.path === relativePath
          );
          return {
            file,
            entity,
            plan: planCatalogFileRelocation(
              file,
              entity as unknown as CatalogEntityRow,
              {
                ...input,
                workspaceRoot: root,
                now,
              },
              { sizeBytes: sourceFile?.sizeBytes ?? null, modifiedAt: null }
            ),
          };
        });
        for (const { file, entity, plan } of planned) {
          Object.assign(file, plan.file);
          if (input.targetFileKind && file.path === input.newPath)
            file.file_kind = input.targetFileKind;
          if (plan.entity) Object.assign(entity, plan.entity, { updated_at: now });
          table('catalog_entity_events').push({
            id: crypto.randomUUID(),
            entity_id: String(entity.id),
            event_type: 'path_moved',
            actor: input.actor ?? 'user',
            summary: 'Catalog file binding moved',
            payload: plan.eventPayload,
            created_at: now,
          });
        }
        invalidateTableIndexes('catalog_entity_files');
        invalidateTableIndexes('catalog_entities');
        invalidateTableIndexes('catalog_entity_events');
        return { updated: planned.length, missingOldPath: movers.length === 0 };
      });
    },
    async updateCatalogEntityPresentation(
      input: CatalogEntityPresentationInput
    ): Promise<CatalogEntityRow | null> {
      return runSerialized(async () => {
        const request = parseCatalogEntityPresentation(input);
        if (!table('catalog_entities').some((row) => row.id === request.entityId)) return null;
        const entity = requireActiveCatalogEntity(request.entityId);
        const planned = planCatalogEntityPresentation(
          entity as unknown as CatalogEntityRow,
          request,
          {
            sourceMetadata: null,
            readSourceNames: () => {
              const files = table('catalog_entity_files').filter(
                (file) => file.entity_id === entity.id && file.status === 'current'
              );
              if (files.length === 0) return null;
              const workspace = table('workspaces').find((row) => row.id === entity.workspace_id);
              const file = files[0];
              if (
                files.length !== 1 ||
                file.workspace_id !== entity.workspace_id ||
                typeof file.path !== 'string' ||
                typeof workspace?.path !== 'string'
              )
                throw new Error('Catalog presentation has no unique file owner.');
              requireHostedCatalogPath(workspace.path, file.path);
              const name = file.path.slice(file.path.lastIndexOf('/') + 1);
              const extension = name.lastIndexOf('.');
              return new Set([name, extension > 0 ? name.slice(0, extension) : name]);
            },
            assertMutable: () => {
              const workspace = table('workspaces').find((row) => row.id === entity.workspace_id);
              if (workspace?.access_mode !== 'writable') {
                throw new Error('Catalog presentation workspace is read-only.');
              }
            },
            now: Date.now(),
          }
        );
        publishCatalogEntity(planned);
        return { ...planned };
      });
    },
    async ensureWorkspaceOwner(
      root: string,
      access?: WorkspaceAccess,
      discovery?: WorkspaceOwnerDiscovery
    ): Promise<number> {
      return runSerialized(async () => ensureHostedWorkspaceOwner(root, access, discovery));
    },
    async registerCatalogEntity(
      input: CatalogEntityRegistrationRequest
    ): Promise<CatalogEntityRow> {
      return runSerialized(async () => {
        const row = planHostedCatalogEntity(input);
        publishCatalogEntity(row);
        return { ...row };
      });
    },
    async registerWorkspaceFile(
      input: CatalogWorkspaceFileRegistrationRequest
    ): Promise<CatalogEntityRow> {
      return runSerialized(async () => {
        if (!input.workspaceRoot)
          throw new Error('Hosted catalog file requires its hydrated workspace owner.');
        parseCatalogFileBindingRequest({ ...input, entityId: 'discovery' });
        requireHostedCatalogPath(
          input.workspaceRoot,
          input.path,
          input.fileKind === 'folder' && (input.entityType ?? 'folder') === 'folder'
        );
        const workspaceId = ensureHostedWorkspaceOwner(input.workspaceRoot);
        const current = table('catalog_entity_files').find((file) => file.path === input.path);
        const existing = current
          ? (table('catalog_entities').find(
              (entity) => entity.id === current.entity_id
            ) as unknown as CatalogEntityRow | undefined)
          : undefined;
        if (
          current &&
          (!existing || current.workspace_id !== workspaceId || existing.workspace_id !== workspaceId)
        )
          throw new Error('Hosted catalog file belongs to another workspace identity.');
        const row =
          existing && !existing.locator.startsWith('file://')
            ? existing
            : planHostedCatalogEntity({
                id: existing?.id,
                type: input.entityType ?? (input.fileKind === 'folder' ? 'folder' : 'file'),
                name: input.name ?? input.path.split('/').pop()!,
                locator: `file://${input.path}`,
                storageType: 'file',
                workspaceRoot: input.workspaceRoot,
                preserveExistingName: true,
                metadata: {
                  ...input.metadata,
                  path: input.path,
                  relativePath: pathRelativeToBoundary(input.path, input.workspaceRoot),
                  fileKind: input.fileKind ?? 'file',
                },
              });
        const plan = planCatalogMemoryFileBinding(
          { ...input, entityId: row.id },
          workspaceId,
          table('catalog_entity_files') as unknown as CatalogFileBindingRow[],
          Date.now(),
          () => crypto.randomUUID()
        );
        publishCatalogEntity(row);
        tables.set(
          'catalog_entity_files',
          plan.files.map((file) => ({ ...file }))
        );
        tables.set('catalog_entity_events', [...table('catalog_entity_events'), ...plan.events]);
        invalidateTableIndexes('catalog_entity_files');
        invalidateTableIndexes('catalog_entity_events');
        return { ...row };
      });
    },

    async createEntityReference(
      row: ChatEntityReferenceIpcRow
    ): Promise<ChatEntityReferenceIpcRow> {
      return runSerialized(async () => createEntityReferenceRaw(row));
    },
    async updateEntityReference(id: string, updates: EntityReferenceUpdates): Promise<void> {
      return runSerialized(async () => {
        const rows = table('entity_references');
        const index = rows.findIndex((row) => row.id === id);
        if (index < 0) return;
        const existing = rows[index] as unknown as ChatEntityReferenceIpcRow;
        const row = updatedEntityReferenceRow(existing, updates);
        if (row.locator !== existing.locator)
          throw new HostedCapabilityError('db.updateEntityReference.native-identity');
        assertEntityReferenceMolecularTarget(
          row,
          (candidateId) =>
            (rows.find((candidate) => candidate.id === candidateId) as unknown as ChatEntityReferenceIpcRow) ??
            null
        );
        rows[index] = { ...row };
        invalidateTableIndexes('entity_references');
      });
    },
    async deleteEntityReference(id: string): Promise<void> {
      return runSerialized(async () => {
        const rows = table('entity_references');
        const row = rows.find((candidate) => candidate.id === id) as unknown as
          | ChatEntityReferenceIpcRow
          | undefined;
        if (!row) return;
        if (
          isFrozenMolecularReference(row) ||
          table('message_references').some((ref) => ref.reference_id === id)
        )
          throw new Error(
            'Saved molecular snapshots and referenced targets are immutable and cannot be deleted here.'
          );
        tables.set(
          'entity_references',
          rows.filter((candidate) => candidate.id !== id)
        );
        invalidateTableIndexes('entity_references');
      });
    },
    async setEntityReferenceWorkspaceRootPathIfMissing(
      id: string,
      root: string
    ): Promise<string | null> {
      return runSerialized(async () => {
        const row = table('entity_references').find((candidate) => candidate.id === id);
        if (!row) return null;
        if (typeof row.workspace_root_path === 'string') return row.workspace_root_path;
        const candidates =
          typeof row.workspace_scope === 'string' && row.workspace_scope.startsWith('folders:')
            ? JSON.parse(row.workspace_scope.slice('folders:'.length))
            : [];
        if (!Array.isArray(candidates) || candidates.length !== 1 || candidates[0] !== root)
          throw new HostedCapabilityError('db.reference-root-recovery.native-evidence');
        row.workspace_root_path = root;
        row.updated_at = Date.now();
        invalidateTableIndexes('entity_references');
        return root;
      });
    },
    async recordEntityReferenceRevision(
      input: EntityReferenceRevisionInput
    ): Promise<EntityReferenceRevisionRow> {
      return runSerialized(async () => {
        if (!table('entity_references').some((row) => row.id === input.referenceId))
          throw new Error('The reference revision target is unavailable.');
        const rows = table('entity_reference_revisions');
        const row = {
          id: crypto.randomUUID(),
          reference_id: input.referenceId,
          revision_number:
            Math.max(
              0,
              ...rows
                .filter((candidate) => candidate.reference_id === input.referenceId)
                .map((candidate) => Number(candidate.revision_number))
            ) + 1,
          changed_by: input.changedBy,
          change_type: input.changeType,
          previous_state: input.previousState ? JSON.stringify(input.previousState) : null,
          new_state: input.newState ? JSON.stringify(input.newState) : null,
          created_at: Date.now(),
        };
        rows.push(row);
        invalidateTableIndexes('entity_reference_revisions');
        return { ...row };
      });
    },

    async bindCatalogEntityFile(input: CatalogFileBindingRequest): Promise<CatalogFileBindingRow> {
      return runSerialized(async () => {
        if (!table('catalog_entities').some((entity) => entity.id === input.entityId)) {
          throw new Error('Catalog file binding entity does not exist.');
        }
        const workspace = input.workspaceRoot
          ? table('workspaces').find(
              (row) =>
                row.path === input.workspaceRoot &&
                row.archived_at == null &&
                row.trashed_at == null
            )
          : undefined;
        if (input.workspaceRoot && !workspace)
          throw new Error('Catalog file binding workspace is not registered.');
        const workspaceId = typeof workspace?.id === 'number' ? workspace.id : null;
        const entity = table('catalog_entities').find((row) => row.id === input.entityId);
        if (entity?.workspace_id !== workspaceId)
          throw new Error('Hosted catalog binding must use its exact entity workspace owner.');
        if (input.workspaceRoot)
          requireHostedCatalogPath(
            input.workspaceRoot,
            input.path,
            input.fileKind === 'folder' && entity?.type === 'folder'
          );
        const plan = planCatalogMemoryFileBinding(
          input,
          workspaceId,
          table('catalog_entity_files') as unknown as CatalogFileBindingRow[],
          Date.now(),
          () => crypto.randomUUID()
        );
        const events = [...table('catalog_entity_events'), ...plan.events];
        tables.set(
          'catalog_entity_files',
          plan.files.map((row) => ({ ...row }))
        );
        tables.set('catalog_entity_events', events);
        invalidateTableIndexes('catalog_entity_files');
        invalidateTableIndexes('catalog_entity_events');
        return plan.binding;
      });
    },
    async linkCatalogEntities(input: CatalogEntityLinkInput): Promise<CatalogEntityLinkRow> {
      return runSerialized(async () => {
        if (!input || typeof input !== 'object')
          throw new Error('Catalog relationship is invalid.');
        const relation = requireCatalogText(input.relation, 'relationship relation');
        const confidence = input.confidence ?? 'suggested';
        if (!['suggested', 'confirmed', 'rejected'].includes(confidence))
          throw new Error('Catalog relationship confidence is invalid.');
        const from = requireActiveCatalogEntity(input.sourceEntityId);
        const to = requireActiveCatalogEntity(input.targetEntityId);
        if (from.workspace_id !== to.workspace_id)
          throw new Error(
            'Hosted catalog relationship endpoints have different workspace owners.'
          );
        const evidence =
          input.evidence == null
            ? null
            : JSON.stringify(catalogJsonObject(input.evidence, 'relationship evidence'));
        const rows = table('catalog_entity_links');
        const existing = rows.find(
          (row) =>
            row.source_entity_id === from.id &&
            row.target_entity_id === to.id &&
            row.relation === relation
        );
        const now = Date.now();
        const row: CatalogEntityLinkRow = {
          id: typeof existing?.id === 'string' ? existing.id : crypto.randomUUID(),
          source_entity_id: input.sourceEntityId,
          target_entity_id: input.targetEntityId,
          relation,
          confidence,
          evidence,
          created_at: typeof existing?.created_at === 'number' ? existing.created_at : now,
          updated_at: now,
        };
        if (existing) Object.assign(existing, row);
        else rows.push({ ...row });
        invalidateTableIndexes('catalog_entity_links');
        return { ...row };
      });
    },
    async recordCatalogEvent(input: CatalogEventInput): Promise<CatalogEventRow> {
      return runSerialized(async () => {
        if (!input || typeof input !== 'object') throw new Error('Catalog event is invalid.');
        if (input.eventType === FASTA_KIND_DECLARATION_EVENT)
          throw new Error(
            'FASTA_KIND_HISTORY_PROTECTED: Native kind history requires the classification owner.'
          );
        const row: CatalogEventRow = {
          id:
            input.id === undefined
              ? crypto.randomUUID()
              : requireCatalogText(input.id, 'event identity'),
          entity_id: requireCatalogText(input.entityId, 'entity identity'),
          event_type: requireCatalogText(input.eventType, 'event type'),
          actor: input.actor === undefined ? 'user' : requireCatalogText(input.actor, 'event actor'),
          summary:
            input.summary == null ? null : requireCatalogText(input.summary, 'event summary'),
          payload:
            input.payload == null
              ? null
              : JSON.stringify(catalogJsonObject(input.payload, 'event payload')),
          created_at: input.createdAt ?? Date.now(),
        };
        if (!Number.isSafeInteger(row.created_at) || row.created_at < 0)
          throw new Error('Catalog event creation time is invalid.');
        requireActiveCatalogEntity(row.entity_id);
        const rows = table('catalog_entity_events');
        const existing = rows.find((event) => event.id === row.id);
        if (existing) {
          if (!Object.entries(row).every(([key, value]) => existing[key] === value))
            throw new Error('Catalog event identity already belongs to a different event.');
        } else {
          rows.push({ ...row });
          invalidateTableIndexes('catalog_entity_events');
        }
        return { ...row };
      });
    },
    async execute(
      sql: string,
      params: SqlValue[] = []
    ): Promise<{ changes: number; lastInsertRowid: number }> {
      return runSerialized(async () => executeRaw(sql, params));
    },

    async select<T = SqlRow[]>(sql: string, params: SqlValue[] = []): Promise<T> {
      return runSerialized(async () => selectRaw<T>(sql, params));
    },
  };

  return {
    ...database,
    withTransaction: <T>(
      work: (tx: {
        execute: (
          sql: string,
          params?: SqlValue[]
        ) => Promise<{ changes: number; lastInsertRowid: number }>;
        select: <R = SqlRow[]>(sql: string, params?: SqlValue[]) => Promise<R>;
      }) => Promise<T>
    ): Promise<T> =>
      withTransaction(() =>
        work({
          execute: async (sql, params = []) => executeRaw(sql, params),
          select: async <R = SqlRow[]>(sql: string, params: SqlValue[] = []) =>
            selectRaw<R>(sql, params),
        })
      ),
    syncLimsTables,
    setBeforeLimsRead: (hook: (() => void) | null) => {
      beforeLimsRead = hook;
    },
    readMountedCatalogSearchRows,
    allocatePrimerCatalogNumber: (workspaceId = 0): Promise<string> =>
      withTransaction(async () => {
        const now = Date.now();
        const prefix = settingValueRaw(`primer_prefix_${workspaceId}`)?.trim() || 'P';
        const counterKey = `primer_counter_global_${prefix}`;
        const stored = Number.parseInt(settingValueRaw(counterKey) ?? '0', 10);
        const pattern = new RegExp(`^${escapeRegExp(prefix)}(\\d+)$`, 'u');
        const existingMax = table('primers').reduce((max, row) => {
          const match = pattern.exec(String(getRowValue(row, 'catalog_number') ?? ''));
          return match ? Math.max(max, Number.parseInt(match[1], 10)) : max;
        }, 0);
        let next = Math.max(Number.isFinite(stored) ? stored : 0, existingMax) + 1;
        const format = (value: number) => `${prefix}${String(value).padStart(3, '0')}`;
        while (
          table('primers').some((row) => getRowValue(row, 'catalog_number') === format(next)) ||
          settingValueRaw(`${PRIMER_CATALOG_RESERVATION_PREFIX}${format(next)}`) !== undefined
        ) {
          next++;
        }
        executeRaw(
          `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
          [counterKey, String(next), now]
        );
        executeRaw(`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)`, [
          `${PRIMER_CATALOG_RESERVATION_PREFIX}${format(next)}`,
          prefix,
          now,
        ]);
        return format(next);
      }),
    replacePrimerProjection: (input: PrimerLegacyProjectionInput): Promise<void> =>
      withTransaction(async () => {
        executeRaw(
          `INSERT INTO primers (
            id, catalog_number, name, sequence, length, tm, gc_percent, origin, origin_details,
            status, vendor, modifications, application, notes, workspace_id, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET catalog_number = excluded.catalog_number,
            name = excluded.name, sequence = excluded.sequence, length = excluded.length,
            tm = excluded.tm, gc_percent = excluded.gc_percent, origin = excluded.origin,
            origin_details = excluded.origin_details, status = excluded.status,
            vendor = excluded.vendor, modifications = excluded.modifications,
            application = excluded.application, notes = excluded.notes,
            workspace_id = excluded.workspace_id, updated_at = excluded.updated_at`,
          [
            input.id,
            input.catalogNumber,
            input.name,
            input.sequence,
            input.length,
            input.tm,
            input.gcPercent,
            input.origin,
            JSON.stringify(input.originDetails),
            'designed',
            input.vendor,
            input.modifications,
            input.application,
            input.notes,
            input.workspaceId,
            input.createdAt,
            input.updatedAt,
          ]
        );
        executeRaw(`DELETE FROM primer_bindings WHERE primer_id = ?`, [input.id]);
        for (const binding of input.bindings) {
          executeRaw(
            `INSERT INTO primer_bindings (
              id, primer_id, sequence_id, binding_start, binding_end, strand, source,
              created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              binding.id,
              input.id,
              binding.sequenceId,
              binding.bindingStart,
              binding.bindingEnd,
              binding.strand,
              binding.source,
              input.createdAt,
              input.updatedAt,
            ]
          );
        }
      }),
    snapshot: (): HostedMemoryDbSnapshot => {
      flushLimsBeforeRead();
      return {
        tables: [...tables].map(([name, rows]) => [name, rows.map(cloneRow)]),
        autoincrement: [...autoincrement],
      };
    },
    createChatTurnWithUserMessage: async (input: CreateChatTurnWithUserMessageRequest) => {
      if (input.turn.conversation_id !== input.message.conversation_id) {
        throw new Error('Chat turn and initial message must belong to the same conversation.');
      }
      const attachments = input.attachment_manifests ?? [];
      if (
        attachments.some((attachment) => !isAgentAttachmentManifest(attachment)) ||
        new Set(attachments.map((attachment) => attachment.id)).size !== attachments.length
      ) {
        throw new Error('Chat turn attachments must be unique valid immutable manifests.');
      }

      await withTransaction(async () => {
        executeRaw(
          `INSERT INTO chat_turns (
            id, conversation_id, route_kind, host_id, provider, model, transport,
            authority_profile_id, permission_mode, route_snapshot_json, status,
            terminal_reason, error, started_at, completed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            input.turn.id,
            input.turn.conversation_id,
            input.turn.route_kind,
            input.turn.host_id,
            input.turn.provider,
            input.turn.model,
            input.turn.transport,
            input.turn.authority_profile_id,
            input.turn.permission_mode,
            input.turn.route_snapshot_json,
            input.turn.status,
            input.turn.terminal_reason,
            input.turn.error,
            input.turn.started_at,
            input.turn.completed_at,
          ]
        );
        executeRaw(
          `INSERT INTO messages (
            id, conversation_id, turn_id, role, content, tool_name, tool_call_id, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            input.message.id,
            input.message.conversation_id,
            input.turn.id,
            input.message.role,
            input.message.content,
            input.message.tool_name,
            input.message.tool_call_id,
            input.message.created_at,
          ]
        );
        for (let position = 0; position < (input.reference_ids ?? []).length; position++) {
          executeRaw(
            `INSERT INTO message_references (message_id, reference_id, position) VALUES (?, ?, ?)`,
            [input.message.id, input.reference_ids?.[position] ?? null, position]
          );
        }
        for (let position = 0; position < attachments.length; position++) {
          const attachment = attachments[position];
          if (!attachment) continue;
          executeRaw(
            `INSERT INTO message_attachments (
              message_id, attachment_id, position, name, media_type, size, sha256, kind
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              input.message.id,
              attachment.id,
              position,
              attachment.name,
              attachment.mediaType,
              attachment.size,
              attachment.sha256,
              attachment.kind,
            ]
          );
        }
        executeRaw(`UPDATE conversations SET updated_at = ? WHERE id = ?`, [
          Date.now(),
          input.message.conversation_id,
        ]);
      });
    },
    commitChatTurnTerminalState: async (
      input: CommitChatTurnTerminalStateRequest
    ): Promise<CommitChatTurnTerminalStateResult> => {
      for (const entry of input.messages) {
        if (
          entry.message.conversation_id !== input.conversation_id ||
          entry.message.turn_id !== input.turn_id
        ) {
          throw new Error('Every terminal message must belong to the committed turn.');
        }
      }
      validateTerminalReferenceProposals(input);

      return withTransaction(async () => {
        const rows = selectRaw<Array<{ status: string; conversation_id: string }>>(
          `SELECT status, conversation_id FROM chat_turns WHERE id = ?`,
          [input.turn_id]
        );
        if (rows[0]?.conversation_id !== input.conversation_id) {
          throw new Error('Chat turn does not belong to the requested conversation.');
        }
        if (rows[0]?.status !== 'running') return { committed: false };

        for (const row of input.proposed_entity_references ?? []) createEntityReferenceRaw(row);

        for (const entry of input.messages) {
          executeRaw(
            `INSERT INTO messages (
              id, conversation_id, turn_id, role, content, tool_name, tool_call_id, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              entry.message.id,
              entry.message.conversation_id,
              input.turn_id,
              entry.message.role,
              entry.message.content,
              entry.message.tool_name,
              entry.message.tool_call_id,
              entry.message.created_at,
            ]
          );
          for (let position = 0; position < entry.reference_ids.length; position++) {
            executeRaw(
              `INSERT INTO message_references (message_id, reference_id, position) VALUES (?, ?, ?)`,
              [entry.message.id, entry.reference_ids[position] ?? null, position]
            );
          }
        }
        executeRaw(
          `UPDATE chat_turns
           SET status = ?, terminal_reason = ?, error = ?, completed_at = ?
           WHERE id = ?`,
          [input.status, input.terminal_reason, input.error, input.completed_at, input.turn_id]
        );
        executeRaw(`UPDATE conversations SET updated_at = ? WHERE id = ?`, [
          Date.now(),
          input.conversation_id,
        ]);
        return { committed: true };
      });
    },
  };
}
