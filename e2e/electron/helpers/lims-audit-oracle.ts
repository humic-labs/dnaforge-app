import type { ElectronApplication, Page } from '@playwright/test';
import type Database from 'better-sqlite3';

export interface LimsAuditEvent {
  eventSeq: number;
  eventType: string;
  subjectTable: string | null;
  subjectId: string | null;
  hash: string | null;
}

export interface LimsAuditFilter {
  subjectId?: string;
  eventType?: string;
}

export interface BenchlingNativeDataSnapshot {
  catalogEntities: number;
  limsEntities: number;
  providerBindings: number;
  catalogLinks: number;
  limsLinks: number;
  limsAuditRows: number;
  pendingReferences: number;
}

export interface LimsStartupRepairSnapshot {
  candidateCount: number;
  eventType: string | null;
  actor: string | null;
}

export interface LimsEntityProjectionSnapshot {
  id: string;
  name: string;
  kind: string;
  registryId: string | null;
  tombstone: number;
  archivedAt: number | null;
  schemaRevisionId: string;
  eventSeq: number;
  fields: string;
}

export interface LimsReviewedTableRecordSnapshot {
  id: string;
  fields: string;
  metadata: string;
}

export interface LimsEntityAndHistorySnapshot {
  rows: Array<Record<string, unknown>>;
  history: Array<Record<string, unknown>>;
}

export interface LimsImportReviewSnapshot {
  catalog: Array<Record<string, unknown>>;
  bindings: Array<Record<string, unknown>>;
  entities: Array<Record<string, unknown>>;
  links: Array<Record<string, unknown>>;
}

export async function readLimsImportReviewSnapshot(
  electronApp: ElectronApplication
): Promise<LimsImportReviewSnapshot> {
  return electronApp.evaluate(({ app }) => {
    const runtime = process as typeof process & { getBuiltinModule(id: string): unknown };
    const module = runtime.getBuiltinModule('module') as typeof import('node:module');
    const path = runtime.getBuiltinModule('path') as typeof import('node:path');
    const requireFromApp = module.createRequire(path.join(app.getAppPath(), 'package.json'));
    const Database = requireFromApp('better-sqlite3') as typeof import('better-sqlite3');
    const db = new Database(path.join(app.getPath('userData'), 'dnaforge.db'), {
      readonly: true,
      fileMustExist: true,
    });
    try {
      db.pragma('busy_timeout = 5000');
      db.pragma('query_only = ON');
      return db.transaction(() => ({
        catalog: db
          .prepare(
            'SELECT id,type,name,locator,storage_type,status,workspace_id FROM catalog_entities ORDER BY id'
          )
          .all() as Array<Record<string, unknown>>,
        bindings: db
          .prepare(
            'SELECT entity_id,path,relative_path,file_kind,status,workspace_id FROM catalog_entity_files ORDER BY entity_id,path'
          )
          .all() as Array<Record<string, unknown>>,
        entities: db
          .prepare(
            'SELECT id,kind,name,fields,schema_id,schema_revision_id,registry_id,registration_status,domain_status,workspace_id,tombstone,archived_at FROM lims_entity ORDER BY id'
          )
          .all() as Array<Record<string, unknown>>,
        links: db
          .prepare(
            'SELECT id,from_entity_id,to_entity_id,type,payload,workspace_id,tombstone,archived_at FROM lims_link ORDER BY id'
          )
          .all() as Array<Record<string, unknown>>,
      }))();
    } finally {
      db.close();
    }
  });
}

const MAX_ARGUMENT_LENGTH = 200;
const FILTER_FIELDS = new Set(['subjectId', 'eventType']);

export async function seedHistoricalPlasmidProjection(
  electronApp: ElectronApplication,
  entityId: string
): Promise<void> {
  boundedText(entityId, 'entityId');
  await electronApp.evaluate(async ({ app }, id) => {
    await new Promise<void>((resolve) => setImmediate(resolve));
    const runtime = process as typeof process & { getBuiltinModule(id: string): unknown };
    const module = runtime.getBuiltinModule('module') as typeof import('node:module');
    const path = runtime.getBuiltinModule('path') as typeof import('node:path');
    const requireFromApp = module.createRequire(path.join(app.getAppPath(), 'package.json'));
    const Database = requireFromApp('better-sqlite3') as typeof import('better-sqlite3');
    const db = new Database(path.join(app.getPath('userData'), 'dnaforge.db'), {
      fileMustExist: true,
    });
    try {
      db.pragma('busy_timeout = 5000');
      db.transaction(() => {
        const result = db
          .prepare(
            `UPDATE lims_entity SET kind='plasmid',
          fields=json_set(fields,'$.notes','Historical Registry note','$.cloningMethod','gibson'),
          registration_status='registered',domain_status='ready'
          WHERE id=? AND kind IN ('sequence','plasmid')`
          )
          .run(id);
        if (result.changes !== 1)
          throw new Error('Historical projection fixture has no unique sequence.');
        db.prepare(
          "UPDATE lims_entity SET fields=json_remove(fields,'$._managedSequenceProjectionVersion') WHERE id=?"
        ).run(id);
      }).immediate();
    } finally {
      db.close();
    }
  }, entityId);
}

export async function probeUncommittedLegacyEntityUpgrade(
  electronApp: ElectronApplication,
  page: Page,
  request: {
    input: {
      workspaceId: number;
      workspaceRoot: string;
      path: string;
      entityId: string;
      expectedContentHash: string;
    };
    mutationToken: string;
    archived: boolean;
  }
): Promise<unknown> {
  boundedText(request.input.entityId, 'entityId');
  boundedText(request.mutationToken, 'mutationToken');
  const ownedWindowHandle = await electronApp.browserWindow(page);
  const probe = async ({ input, mutationToken, archived }: typeof request) => {
    const api = window.electronAPI;
    await api.db.execute('BEGIN');
    try {
      let authorityWrite = 'accepted';
      try {
        await api.db.execute('UPDATE lims_entity SET tombstone=?,archived_at=? WHERE id=?', [
          archived ? 0 : 1,
          archived ? null : 1,
          input.entityId,
        ]);
      } catch (error) {
        authorityWrite = String(error);
      }
      try {
        return {
          authorityWrite,
          accepted: await api.lims.upgradeLegacyEntityArtifact(input, mutationToken),
        };
      } catch (error) {
        return { authorityWrite, refused: String(error) };
      }
    } finally {
      await api.db.execute('ROLLBACK');
    }
  };
  return ownedWindowHandle.evaluate(
    (ownedWindow, script) => ownedWindow.webContents.executeJavaScript(script),
    `(${probe.toString()})(${JSON.stringify(request)})`
  );
}

export async function seedHistoricalUnassignedRegistryPrimer(
  electronApp: ElectronApplication,
  input: { id: string; name: string; bases: string; contentHash: string; registryId: string }
): Promise<void> {
  for (const [field, value] of Object.entries(input)) boundedText(value, field);
  await electronApp.evaluate(async ({ app }, primer) => {
    await new Promise<void>((resolve) => setImmediate(resolve));
    const runtimeProcess = process as typeof process & { getBuiltinModule(id: string): unknown };
    const moduleBuiltin = runtimeProcess.getBuiltinModule('module') as typeof import('node:module');
    const pathBuiltin = runtimeProcess.getBuiltinModule('path') as typeof import('node:path');
    const requireFromApp = moduleBuiltin.createRequire(
      pathBuiltin.join(app.getAppPath(), 'package.json')
    );
    const Database = requireFromApp('better-sqlite3') as typeof import('better-sqlite3');
    const db = new Database(pathBuiltin.join(app.getPath('userData'), 'dnaforge.db'), {
      fileMustExist: true,
    });
    try {
      db.pragma('busy_timeout = 5000');
      db.pragma('foreign_keys = ON');
      db.prepare(
        `INSERT INTO lims_entity (
        id, kind, schema_id, schema_revision_id, name, registry_id, fields, registration_status,
        domain_status, workspace_id, actor, event_seq, tombstone, created_at, updated_at, archived_at)
        VALUES (?, 'oligo', 'schema-entity-oligo', 'schema-entity-oligo-v1', ?, ?, ?, 'registered',
          'verified', NULL, 'legacy-import', NULL, 0, ?, ?, NULL)`
      ).run(
        primer.id,
        primer.name,
        primer.registryId,
        JSON.stringify({
          sequence: {
            mode: 'inline',
            bases: primer.bases,
            contentHash: primer.contentHash,
            length: primer.bases.length,
            topology: 'linear',
          },
          use: 'primer',
          notes: 'Existing primer notes',
          status: 'verified',
        }),
        1_700_000_000_000,
        1_700_000_001_000
      );
    } finally {
      db.close();
    }
  }, input);
}

interface SqliteAuditRow {
  event_seq: number;
  event_type: string;
  subject_table: string | null;
  subject_id: string | null;
  hash: string | null;
}

function boundedText(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`LIMS ledger oracle: ${field} must be a non-empty string`);
  }
  if (value.length > MAX_ARGUMENT_LENGTH) {
    throw new Error(`LIMS ledger oracle: ${field} must be at most 200 characters`);
  }
  return value;
}

function parseFilter(value: unknown): LimsAuditFilter {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('LIMS ledger oracle: filter must be a plain object');
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new Error('LIMS ledger oracle: filter must not inherit properties');
  }

  const descriptors = Object.getOwnPropertyDescriptors(value);
  for (const key of Reflect.ownKeys(descriptors)) {
    if (typeof key !== 'string' || !FILTER_FIELDS.has(key)) {
      throw new Error(`LIMS ledger oracle: unknown filter field ${String(key)}`);
    }
    const descriptor = descriptors[key];
    if (!descriptor || !('value' in descriptor)) {
      throw new Error(`LIMS ledger oracle: ${key} must be a data property`);
    }
  }

  const subjectId =
    descriptors.subjectId === undefined
      ? undefined
      : boundedText(descriptors.subjectId.value, 'subjectId');
  const eventType =
    descriptors.eventType === undefined
      ? undefined
      : boundedText(descriptors.eventType.value, 'eventType');
  if (subjectId === undefined && eventType === undefined) {
    throw new Error('LIMS ledger oracle: at least one filter is required');
  }
  return { subjectId, eventType };
}

export async function readLimsAuditEvents(
  electronApp: ElectronApplication,
  filter: LimsAuditFilter
): Promise<LimsAuditEvent[]> {
  const { subjectId, eventType } = parseFilter(filter);
  return electronApp.evaluate(
    ({ app }, input: LimsAuditFilter) => {
      const runtimeProcess = process as typeof process & {
        getBuiltinModule(id: string): unknown;
      };
      const moduleBuiltin = runtimeProcess.getBuiltinModule(
        'module'
      ) as typeof import('node:module');
      const pathBuiltin = runtimeProcess.getBuiltinModule('path') as typeof import('node:path');
      const requireFromApp = moduleBuiltin.createRequire(
        pathBuiltin.join(app.getAppPath(), 'package.json')
      );
      const Database = requireFromApp('better-sqlite3') as typeof import('better-sqlite3');
      const db = new Database(pathBuiltin.join(app.getPath('userData'), 'dnaforge.db'), {
        readonly: true,
        fileMustExist: true,
      });
      try {
        db.pragma('busy_timeout = 5000');
        db.pragma('query_only = ON');
        const conditions: string[] = [];
        const parameters: string[] = [];
        if (input.subjectId !== undefined) {
          conditions.push('subject_id = ?');
          parameters.push(input.subjectId);
        }
        if (input.eventType !== undefined) {
          conditions.push('event_type = ?');
          parameters.push(input.eventType);
        }
        const rows = db
          .prepare(
            `SELECT event_seq, event_type, subject_table, subject_id, hash
               FROM lims_audit
              WHERE ${conditions.join(' AND ')}
              ORDER BY event_seq ASC
              LIMIT 100`
          )
          .all(...parameters) as SqliteAuditRow[];
        return rows.map((row) => ({
          eventSeq: row.event_seq,
          eventType: row.event_type,
          subjectTable: row.subject_table,
          subjectId: row.subject_id,
          hash: row.hash,
        }));
      } finally {
        db.close();
      }
    },
    { subjectId, eventType }
  );
}

export async function seedLimsStartupRepairCandidate(
  electronApp: ElectronApplication,
  workspaceId: number
): Promise<void> {
  if (!Number.isSafeInteger(workspaceId) || workspaceId <= 0) {
    throw new Error('LIMS ledger oracle: workspaceId must be a positive safe integer');
  }
  await electronApp.evaluate(async ({ app }, candidateWorkspaceId: number) => {
    await new Promise<void>((resolve) => setImmediate(resolve));
    const runtimeProcess = process as typeof process & {
      getBuiltinModule(id: string): unknown;
    };
    const moduleBuiltin = runtimeProcess.getBuiltinModule('module') as typeof import('node:module');
    const pathBuiltin = runtimeProcess.getBuiltinModule('path') as typeof import('node:path');
    const requireFromApp = moduleBuiltin.createRequire(
      pathBuiltin.join(app.getAppPath(), 'package.json')
    );
    const Database = requireFromApp('better-sqlite3') as typeof import('better-sqlite3');
    const db = new Database(pathBuiltin.join(app.getPath('userData'), 'dnaforge.db'), {
      fileMustExist: true,
    });
    try {
      db.pragma('busy_timeout = 5000');
      const seed = db.transaction((id: number) => {
        db.prepare(
          `UPDATE lims_safety_legacy_scan_state
              SET status = 'pending', completed_at = NULL, last_workspace_id = 0
            WHERE id = 1`
        ).run();
        db.prepare('INSERT INTO lims_safety_legacy_scan_candidates (workspace_id) VALUES (?)').run(
          id
        );
      });
      seed.immediate(candidateWorkspaceId);
    } finally {
      db.close();
    }
  }, workspaceId);
}

export async function seedLegacyManagedSequenceReference(
  electronApp: ElectronApplication,
  entityId: string,
  packageRoot: string
): Promise<void> {
  const id = boundedText(entityId, 'entityId');
  const root = boundedText(packageRoot, 'packageRoot');
  await electronApp.evaluate(
    async ({ app }, request: { id: string; root: string }) => {
      await new Promise<void>((resolve) => setImmediate(resolve));
      const runtimeProcess = process as typeof process & {
        getBuiltinModule(id: string): unknown;
      };
      const moduleBuiltin = runtimeProcess.getBuiltinModule(
        'module'
      ) as typeof import('node:module');
      const pathBuiltin = runtimeProcess.getBuiltinModule('path') as typeof import('node:path');
      const requireFromApp = moduleBuiltin.createRequire(
        pathBuiltin.join(app.getAppPath(), 'package.json')
      );
      const Database = requireFromApp('better-sqlite3') as typeof import('better-sqlite3');
      const db = new Database(pathBuiltin.join(app.getPath('userData'), 'dnaforge.db'), {
        fileMustExist: true,
      });
      try {
        db.pragma('busy_timeout = 5000');
        const changed = db
          .prepare(
            "UPDATE lims_entity SET fields=json_set(fields,'$._managedSequenceDocument',json(?)) WHERE id=? AND tombstone=1"
          )
          .run(
            JSON.stringify({
              kind: 'managed-sequence',
              packageId: request.id,
              packageRoot: request.root,
            }),
            request.id
          ).changes;
        if (changed !== 1)
          throw new Error('LIMS ledger oracle: the legacy archived sequence row is missing.');
      } finally {
        db.close();
      }
    },
    { id, root }
  );
}

export async function readLimsStartupRepairSnapshot(
  electronApp: ElectronApplication,
  entityId: string
): Promise<LimsStartupRepairSnapshot> {
  const id = boundedText(entityId, 'entityId');
  return electronApp.evaluate(({ app }, subjectId: string) => {
    const runtimeProcess = process as typeof process & {
      getBuiltinModule(id: string): unknown;
    };
    const moduleBuiltin = runtimeProcess.getBuiltinModule('module') as typeof import('node:module');
    const pathBuiltin = runtimeProcess.getBuiltinModule('path') as typeof import('node:path');
    const requireFromApp = moduleBuiltin.createRequire(
      pathBuiltin.join(app.getAppPath(), 'package.json')
    );
    const Database = requireFromApp('better-sqlite3') as typeof import('better-sqlite3');
    const db = new Database(pathBuiltin.join(app.getPath('userData'), 'dnaforge.db'), {
      readonly: true,
      fileMustExist: true,
    });
    try {
      db.pragma('busy_timeout = 5000');
      db.pragma('query_only = ON');
      const row = db
        .prepare(
          `SELECT
             (SELECT COUNT(*) FROM lims_safety_legacy_scan_candidates) AS candidate_count,
             event_type,
             actor
           FROM lims_audit
           WHERE subject_table = 'lims_entity' AND subject_id = ?
             AND event_type = 'entity_restored'
             AND actor = 'workspace-reconcile-missing-authority-repair'
           ORDER BY event_seq DESC
           LIMIT 1`
        )
        .get(subjectId) as
        | { candidate_count: number; event_type: string | null; actor: string | null }
        | undefined;
      return {
        candidateCount: row?.candidate_count ?? 0,
        eventType: row?.event_type ?? null,
        actor: row?.actor ?? null,
      };
    } finally {
      db.close();
    }
  }, id);
}

export async function readBenchlingNativeDataSnapshot(
  electronApp: ElectronApplication,
  workspacePath: string
): Promise<BenchlingNativeDataSnapshot> {
  const path = boundedText(workspacePath, 'workspacePath');
  return electronApp.evaluate(({ app }, selectedWorkspacePath: string) => {
    const runtimeProcess = process as typeof process & {
      getBuiltinModule(id: string): unknown;
    };
    const moduleBuiltin = runtimeProcess.getBuiltinModule('module') as typeof import('node:module');
    const pathBuiltin = runtimeProcess.getBuiltinModule('path') as typeof import('node:path');
    const requireFromApp = moduleBuiltin.createRequire(
      pathBuiltin.join(app.getAppPath(), 'package.json')
    );
    const Database = requireFromApp('better-sqlite3') as typeof import('better-sqlite3');
    const db = new Database(pathBuiltin.join(app.getPath('userData'), 'dnaforge.db'), {
      readonly: true,
      fileMustExist: true,
    });
    try {
      db.pragma('busy_timeout = 5000');
      db.pragma('query_only = ON');
      return db
        .prepare(
          `WITH selected_workspace AS (SELECT id FROM workspaces WHERE path = ?)
           , pending_reference_births AS (
             SELECT DISTINCT
               json_extract(entity.value, '$.entityId') || '|' ||
               json_extract(unresolved.value, '$.link.type') || '|' ||
               COALESCE(json_extract(unresolved.value, '$.link.kind'), '') || '|' ||
               lower(trim(json_extract(unresolved.value, '$.link.label'))) AS ref_key
             FROM lims_audit AS audit,
                  json_each(audit.payload, '$.insertedEntityIds') AS entity,
                  json_each(audit.payload, '$.unresolvedLinks') AS unresolved
             WHERE audit.event_type = 'import_batch_applied'
               AND audit.workspace_id IN selected_workspace
               AND json_extract(entity.value, '$.recordId') =
                   json_extract(unresolved.value, '$.recordId')
               AND json_extract(unresolved.value, '$.link.severity') IN
                   ('provisional_stub', 'ambiguous')
           )
           SELECT
             (SELECT COUNT(*) FROM catalog_entities WHERE workspace_id IN selected_workspace) AS catalogEntities,
             (SELECT COUNT(*) FROM lims_entity WHERE workspace_id IN selected_workspace) AS limsEntities,
             (SELECT COUNT(*) FROM catalog_provider_bindings b JOIN catalog_entities e ON e.id = b.entity_id WHERE e.workspace_id IN selected_workspace) AS providerBindings,
             (SELECT COUNT(*) FROM catalog_entity_links l JOIN catalog_entities e ON e.id = l.source_entity_id WHERE e.workspace_id IN selected_workspace) AS catalogLinks,
             (SELECT COUNT(*) FROM lims_link l JOIN lims_entity e ON e.id = l.from_entity_id WHERE e.workspace_id IN selected_workspace AND l.tombstone = 0) AS limsLinks,
             (SELECT COUNT(*) FROM lims_audit WHERE workspace_id IN selected_workspace) AS limsAuditRows,
             (SELECT COUNT(*) FROM pending_reference_births) AS pendingReferences;`
        )
        .get(selectedWorkspacePath) as BenchlingNativeDataSnapshot;
    } finally {
      db.close();
    }
  }, path);
}

export async function readLimsEntityProjectionByStableObjectId(
  electronApp: ElectronApplication,
  stableObjectId: string
): Promise<LimsEntityProjectionSnapshot[]> {
  const id = boundedText(stableObjectId, 'stableObjectId');
  return electronApp.evaluate(({ app }, requestedStableObjectId: string) => {
    const runtimeProcess = process as typeof process & {
      getBuiltinModule(id: string): unknown;
    };
    const moduleBuiltin = runtimeProcess.getBuiltinModule('module') as typeof import('node:module');
    const pathBuiltin = runtimeProcess.getBuiltinModule('path') as typeof import('node:path');
    const requireFromApp = moduleBuiltin.createRequire(
      pathBuiltin.join(app.getAppPath(), 'package.json')
    );
    const Database = requireFromApp('better-sqlite3') as typeof import('better-sqlite3');
    const db = new Database(pathBuiltin.join(app.getPath('userData'), 'dnaforge.db'), {
      readonly: true,
      fileMustExist: true,
    });
    try {
      db.pragma('busy_timeout = 5000');
      db.pragma('query_only = ON');
      const rows = db
        .prepare(
          `SELECT l.id, l.name, l.kind, l.registry_id, l.tombstone, l.archived_at,
                  l.schema_revision_id, l.event_seq, l.fields
             FROM lims_entity AS l
             JOIN catalog_provider_bindings AS b ON b.entity_id = l.id
            WHERE b.stable_object_id = ?`
        )
        .all(requestedStableObjectId) as Array<{
        id: string;
        name: string;
        kind: string;
        registry_id: string | null;
        tombstone: number;
        archived_at: number | null;
        schema_revision_id: string;
        event_seq: number;
        fields: string;
      }>;
      return rows.map((row) => ({
        id: row.id,
        name: row.name,
        kind: row.kind,
        registryId: row.registry_id,
        tombstone: row.tombstone,
        archivedAt: row.archived_at,
        schemaRevisionId: row.schema_revision_id,
        eventSeq: row.event_seq,
        fields: row.fields,
      }));
    } finally {
      db.close();
    }
  }, id);
}

export async function readLimsEntityProjectionById(
  electronApp: ElectronApplication,
  entityId: string
): Promise<LimsEntityProjectionSnapshot[]> {
  const id = boundedText(entityId, 'entityId');
  return electronApp.evaluate(({ app }, requestedEntityId: string) => {
    const runtimeProcess = process as typeof process & {
      getBuiltinModule(id: string): unknown;
    };
    const moduleBuiltin = runtimeProcess.getBuiltinModule('module') as typeof import('node:module');
    const pathBuiltin = runtimeProcess.getBuiltinModule('path') as typeof import('node:path');
    const requireFromApp = moduleBuiltin.createRequire(
      pathBuiltin.join(app.getAppPath(), 'package.json')
    );
    const Database = requireFromApp('better-sqlite3') as typeof import('better-sqlite3');
    const db = new Database(pathBuiltin.join(app.getPath('userData'), 'dnaforge.db'), {
      readonly: true,
      fileMustExist: true,
    });
    try {
      db.pragma('busy_timeout = 5000');
      db.pragma('query_only = ON');
      const rows = db
        .prepare(
          `SELECT id, name, kind, registry_id, tombstone, archived_at,
                  schema_revision_id, event_seq, fields
             FROM lims_entity
            WHERE id = ?`
        )
        .all(requestedEntityId) as Array<{
        id: string;
        name: string;
        kind: string;
        registry_id: string | null;
        tombstone: number;
        archived_at: number | null;
        schema_revision_id: string;
        event_seq: number;
        fields: string;
      }>;
      return rows.map((row) => ({
        id: row.id,
        name: row.name,
        kind: row.kind,
        registryId: row.registry_id,
        tombstone: row.tombstone,
        archivedAt: row.archived_at,
        schemaRevisionId: row.schema_revision_id,
        eventSeq: row.event_seq,
        fields: row.fields,
      }));
    } finally {
      db.close();
    }
  }, id);
}

export function readLimsStrainProjectionInReadonlyDb(
  db: Pick<Database.Database, 'readonly' | 'prepare'>,
  workspaceId: number,
  entityId: string
): { id: string; name: string } | undefined {
  if (db.readonly !== true) throw new Error('LIMS projection oracle requires a read-only database');
  if (!Number.isSafeInteger(workspaceId) || workspaceId < 1)
    throw new Error('LIMS projection oracle requires a positive workspace id');
  const id = boundedText(entityId, 'entityId');
  return db
    .prepare<
      [number, string],
      { id: string; name: string }
    >("SELECT id, name FROM lims_entity WHERE kind='strain' AND workspace_id=? AND id=?")
    .get(workspaceId, id);
}

export interface LimsLinkFilter {
  fromEntityId: string;
  toEntityId?: string;
  type?: string;
}

export async function countLimsLinks(
  electronApp: ElectronApplication,
  filter: LimsLinkFilter
): Promise<number> {
  const request = {
    fromEntityId: boundedText(filter.fromEntityId, 'fromEntityId'),
    toEntityId:
      filter.toEntityId === undefined ? null : boundedText(filter.toEntityId, 'toEntityId'),
    type: filter.type === undefined ? null : boundedText(filter.type, 'type'),
  };
  return electronApp.evaluate(({ app }, requested) => {
    const runtimeProcess = process as typeof process & {
      getBuiltinModule(id: string): unknown;
    };
    const moduleBuiltin = runtimeProcess.getBuiltinModule('module') as typeof import('node:module');
    const pathBuiltin = runtimeProcess.getBuiltinModule('path') as typeof import('node:path');
    const requireFromApp = moduleBuiltin.createRequire(
      pathBuiltin.join(app.getAppPath(), 'package.json')
    );
    const Database = requireFromApp('better-sqlite3') as typeof import('better-sqlite3');
    const db = new Database(pathBuiltin.join(app.getPath('userData'), 'dnaforge.db'), {
      readonly: true,
      fileMustExist: true,
    });
    try {
      db.pragma('busy_timeout = 5000');
      db.pragma('query_only = ON');
      const row = db
        .prepare(
          `SELECT COUNT(*) AS n
             FROM lims_link
            WHERE from_entity_id = ?
              AND (? IS NULL OR to_entity_id = ?)
              AND (? IS NULL OR type = ?)
              AND tombstone = 0`
        )
        .get(
          requested.fromEntityId,
          requested.toEntityId,
          requested.toEntityId,
          requested.type,
          requested.type
        ) as { n: number };
      return row.n;
    } finally {
      db.close();
    }
  }, request);
}

export async function readLimsReviewedTableRecords(
  electronApp: ElectronApplication,
  workspacePath: string
): Promise<LimsReviewedTableRecordSnapshot[]> {
  const path = boundedText(workspacePath, 'workspacePath');
  return electronApp.evaluate(({ app }, requestedWorkspacePath: string) => {
    const runtimeProcess = process as typeof process & {
      getBuiltinModule(id: string): unknown;
    };
    const moduleBuiltin = runtimeProcess.getBuiltinModule('module') as typeof import('node:module');
    const pathBuiltin = runtimeProcess.getBuiltinModule('path') as typeof import('node:path');
    const requireFromApp = moduleBuiltin.createRequire(
      pathBuiltin.join(app.getAppPath(), 'package.json')
    );
    const Database = requireFromApp('better-sqlite3') as typeof import('better-sqlite3');
    const db = new Database(pathBuiltin.join(app.getPath('userData'), 'dnaforge.db'), {
      readonly: true,
      fileMustExist: true,
    });
    try {
      db.pragma('busy_timeout = 5000');
      db.pragma('query_only = ON');
      return db
        .prepare(
          `SELECT e.id, l.fields, e.metadata
             FROM catalog_entities AS e
             JOIN lims_entity AS l ON l.id = e.id
             JOIN workspaces AS w ON w.id = e.workspace_id
            WHERE e.type = 'record' AND w.path = ?`
        )
        .all(requestedWorkspacePath) as LimsReviewedTableRecordSnapshot[];
    } finally {
      db.close();
    }
  }, path);
}

export async function readLimsWorkspaceRetentionSnapshot(
  electronApp: ElectronApplication,
  workspaceId: number
): Promise<{
  entities: Array<Record<string, unknown>>;
  links: Array<Record<string, unknown>>;
  history: Array<Record<string, unknown>>;
}> {
  if (!Number.isSafeInteger(workspaceId) || workspaceId <= 0) {
    throw new Error('LIMS ledger oracle: workspaceId must be a positive safe integer');
  }
  return electronApp.evaluate(({ app }, selectedWorkspaceId: number) => {
    const runtimeProcess = process as typeof process & {
      getBuiltinModule(id: string): unknown;
    };
    const moduleBuiltin = runtimeProcess.getBuiltinModule('module') as typeof import('node:module');
    const pathBuiltin = runtimeProcess.getBuiltinModule('path') as typeof import('node:path');
    const requireFromApp = moduleBuiltin.createRequire(
      pathBuiltin.join(app.getAppPath(), 'package.json')
    );
    const Database = requireFromApp('better-sqlite3') as typeof import('better-sqlite3');
    const db = new Database(pathBuiltin.join(app.getPath('userData'), 'dnaforge.db'), {
      readonly: true,
      fileMustExist: true,
    });
    try {
      db.pragma('busy_timeout = 5000');
      db.pragma('query_only = ON');
      return db.transaction(() => ({
        entities: db
          .prepare('SELECT * FROM lims_entity WHERE workspace_id = ? ORDER BY id')
          .all(selectedWorkspaceId) as Array<Record<string, unknown>>,
        links: db
          .prepare('SELECT * FROM lims_link WHERE workspace_id = ? ORDER BY id')
          .all(selectedWorkspaceId) as Array<Record<string, unknown>>,
        history: db
          .prepare('SELECT * FROM lims_audit WHERE workspace_id = ? ORDER BY event_seq')
          .all(selectedWorkspaceId) as Array<Record<string, unknown>>,
      }))();
    } finally {
      db.close();
    }
  }, workspaceId);
}

export async function readLimsEntityAndHistorySnapshot(
  electronApp: ElectronApplication,
  entityIds: readonly string[]
): Promise<LimsEntityAndHistorySnapshot> {
  if (!Array.isArray(entityIds) || entityIds.length === 0 || entityIds.length > 10) {
    throw new Error('LIMS ledger oracle: supply between 1 and 10 entity IDs');
  }
  const ids = entityIds.map((id) => boundedText(id, 'entityId'));
  return electronApp.evaluate(({ app }, requestedIds: string[]) => {
    const runtimeProcess = process as typeof process & {
      getBuiltinModule(id: string): unknown;
    };
    const moduleBuiltin = runtimeProcess.getBuiltinModule('module') as typeof import('node:module');
    const pathBuiltin = runtimeProcess.getBuiltinModule('path') as typeof import('node:path');
    const requireFromApp = moduleBuiltin.createRequire(
      pathBuiltin.join(app.getAppPath(), 'package.json')
    );
    const Database = requireFromApp('better-sqlite3') as typeof import('better-sqlite3');
    const db = new Database(pathBuiltin.join(app.getPath('userData'), 'dnaforge.db'), {
      readonly: true,
      fileMustExist: true,
    });
    try {
      db.pragma('busy_timeout = 5000');
      db.pragma('query_only = ON');
      const placeholders = requestedIds.map(() => '?').join(',');
      return {
        rows: db
          .prepare(`SELECT * FROM lims_entity WHERE id IN (${placeholders}) ORDER BY id`)
          .all(...requestedIds) as Array<Record<string, unknown>>,
        history: db
          .prepare(
            `SELECT * FROM lims_audit WHERE subject_id IN (${placeholders}) ORDER BY event_seq`
          )
          .all(...requestedIds) as Array<Record<string, unknown>>,
      };
    } finally {
      db.close();
    }
  }, ids);
}

export type LimsProjectionRefusalTarget =
  | { scope: 'entity'; entityId: string }
  | { scope: 'strain' };

export async function setLimsProjectionRefusal(
  electronApp: ElectronApplication,
  target: LimsProjectionRefusalTarget,
  enabled: boolean
): Promise<void> {
  if (typeof enabled !== 'boolean' || !target || !['entity', 'strain'].includes(target.scope)) {
    throw new Error('LIMS projection refusal: invalid fixed operation');
  }
  const allowedKeys = target.scope === 'entity' ? ['scope', 'entityId'] : ['scope'];
  if (Object.keys(target).some((key) => !allowedKeys.includes(key))) {
    throw new Error('LIMS projection refusal: unexpected operation fields');
  }
  if (
    target.scope === 'entity' &&
    (typeof target.entityId !== 'string' ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(target.entityId))
  ) {
    throw new Error('LIMS projection refusal: entityId must be a UUID');
  }
  await electronApp.evaluate(
    async (
      { app },
      operation: {
        target: LimsProjectionRefusalTarget;
        enabled: boolean;
      }
    ) => {
      await new Promise<void>((resolve) => setImmediate(resolve));
      const runtimeProcess = process as typeof process & {
        getBuiltinModule(id: string): unknown;
      };
      const moduleBuiltin = runtimeProcess.getBuiltinModule(
        'module'
      ) as typeof import('node:module');
      const pathBuiltin = runtimeProcess.getBuiltinModule('path') as typeof import('node:path');
      const requireFromApp = moduleBuiltin.createRequire(
        pathBuiltin.join(app.getAppPath(), 'package.json')
      );
      const Database = requireFromApp('better-sqlite3') as typeof import('better-sqlite3');
      const db = new Database(pathBuiltin.join(app.getPath('userData'), 'dnaforge.db'), {
        fileMustExist: true,
      });
      try {
        db.pragma('busy_timeout = 5000');
        if (operation.target.scope === 'entity') {
          if (operation.enabled) {
            db.exec(`CREATE TRIGGER e2e3352_projection_refusal BEFORE INSERT ON lims_entity
            WHEN NEW.id = '${operation.target.entityId}'
            BEGIN SELECT RAISE(ABORT, 'fixture projection refusal'); END`);
          } else db.exec('DROP TRIGGER IF EXISTS e2e3352_projection_refusal');
        } else if (operation.enabled) {
          db.exec(`CREATE TRIGGER e2e3352_ui_refusal BEFORE INSERT ON lims_entity
          WHEN NEW.kind = 'strain'
          BEGIN SELECT RAISE(ABORT, 'fixture projection refusal'); END`);
        } else db.exec('DROP TRIGGER IF EXISTS e2e3352_ui_refusal');
      } finally {
        db.close();
      }
    },
    { target, enabled }
  );
}

export async function deleteLimsEntityProjection(
  electronApp: ElectronApplication,
  entityId: string
): Promise<number> {
  const id = boundedText(entityId, 'entityId');
  return electronApp.evaluate(async ({ app }, entityId: string) => {
    await new Promise<void>((resolve) => setImmediate(resolve));
    const runtimeProcess = process as typeof process & {
      getBuiltinModule(id: string): unknown;
    };
    const moduleBuiltin = runtimeProcess.getBuiltinModule('module') as typeof import('node:module');
    const pathBuiltin = runtimeProcess.getBuiltinModule('path') as typeof import('node:path');
    const requireFromApp = moduleBuiltin.createRequire(
      pathBuiltin.join(app.getAppPath(), 'package.json')
    );
    const Database = requireFromApp('better-sqlite3') as typeof import('better-sqlite3');
    const db = new Database(pathBuiltin.join(app.getPath('userData'), 'dnaforge.db'), {
      fileMustExist: true,
    });
    try {
      db.pragma('busy_timeout = 5000');
      db.pragma('foreign_keys = ON');
      if (db.pragma('foreign_keys', { simple: true }) !== 1) {
        throw new Error('LIMS ledger oracle: foreign_keys did not enable');
      }
      const remove = db.transaction((targetId: string) =>
        db.prepare(`DELETE FROM lims_entity WHERE id = ?`).run(targetId)
      );
      return remove.immediate(entityId).changes;
    } finally {
      db.close();
    }
  }, id);
}

export async function setLimsEntityArtifactSchema(
  electronApp: ElectronApplication,
  entityId: string,
  schema: string
): Promise<number> {
  const id = boundedText(entityId, 'entityId');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(id)) {
    throw new Error('LIMS ledger oracle: entityId must be a UUID');
  }
  const artifactSchema = boundedText(schema, 'schema');
  return electronApp.evaluate(
    async ({ app }, request: { entityId: string; schema: string }) => {
      await new Promise<void>((resolve) => setImmediate(resolve));
      const runtimeProcess = process as typeof process & {
        getBuiltinModule(id: string): unknown;
      };
      const moduleBuiltin = runtimeProcess.getBuiltinModule(
        'module'
      ) as typeof import('node:module');
      const pathBuiltin = runtimeProcess.getBuiltinModule('path') as typeof import('node:path');
      const requireFromApp = moduleBuiltin.createRequire(
        pathBuiltin.join(app.getAppPath(), 'package.json')
      );
      const Database = requireFromApp('better-sqlite3') as typeof import('better-sqlite3');
      const db = new Database(pathBuiltin.join(app.getPath('userData'), 'dnaforge.db'), {
        fileMustExist: true,
      });
      try {
        db.pragma('busy_timeout = 5000');
        db.pragma('foreign_keys = ON');
        return db
          .prepare(
            "UPDATE lims_entity SET fields=json_set(fields,'$.artifact.schema',?) WHERE id=?"
          )
          .run(request.schema, request.entityId).changes;
      } finally {
        db.close();
      }
    },
    { entityId: id, schema: artifactSchema }
  );
}

export async function deleteLimsEntityProjectionGraph(
  electronApp: ElectronApplication,
  entityIds: readonly string[]
): Promise<{ entities: number; links: number }> {
  if (entityIds.length === 0 || entityIds.length > 100) {
    throw new Error('LIMS ledger oracle: entityIds must contain between 1 and 100 ids');
  }
  const ids = entityIds.map((entityId) => boundedText(entityId, 'entityId'));
  return electronApp.evaluate(async ({ app }, requestedIds: string[]) => {
    await new Promise<void>((resolve) => setImmediate(resolve));
    const runtimeProcess = process as typeof process & {
      getBuiltinModule(id: string): unknown;
    };
    const moduleBuiltin = runtimeProcess.getBuiltinModule('module') as typeof import('node:module');
    const pathBuiltin = runtimeProcess.getBuiltinModule('path') as typeof import('node:path');
    const requireFromApp = moduleBuiltin.createRequire(
      pathBuiltin.join(app.getAppPath(), 'package.json')
    );
    const Database = requireFromApp('better-sqlite3') as typeof import('better-sqlite3');
    const db = new Database(pathBuiltin.join(app.getPath('userData'), 'dnaforge.db'), {
      fileMustExist: true,
    });
    try {
      db.pragma('busy_timeout = 5000');
      db.pragma('foreign_keys = ON');
      if (db.pragma('foreign_keys', { simple: true }) !== 1) {
        throw new Error('LIMS ledger oracle: foreign_keys did not enable');
      }
      const placeholders = requestedIds.map(() => '?').join(', ');
      const remove = db.transaction((targetIds: string[]) => {
        const links = db
          .prepare(
            `DELETE FROM lims_link
              WHERE from_entity_id IN (${placeholders})
                 OR to_entity_id IN (${placeholders})`
          )
          .run(...targetIds, ...targetIds).changes;
        const entities = db
          .prepare(`DELETE FROM lims_entity WHERE id IN (${placeholders})`)
          .run(...targetIds).changes;
        return { entities, links };
      });
      return remove.immediate(requestedIds);
    } finally {
      db.close();
    }
  }, ids);
}

export async function primerRelationshipProjectionOracle(
  electronApp: ElectronApplication,
  input: { primerId: string; remove?: boolean }
): Promise<Array<Record<string, unknown>>> {
  if (!input.primerId.startsWith('e2e3346-relationships-') || input.primerId.length > 150)
    throw new Error('The relationship oracle accepts only its synthetic primer identity.');
  return electronApp.evaluate(({ app }, request) => {
    const runtime = process as typeof process & { getBuiltinModule(id: string): unknown };
    const module = runtime.getBuiltinModule('module') as typeof import('node:module');
    const path = runtime.getBuiltinModule('path') as typeof import('node:path');
    const requireFromApp = module.createRequire(path.join(app.getAppPath(), 'package.json'));
    const Database = requireFromApp('better-sqlite3') as typeof import('better-sqlite3');
    const db = new Database(path.join(app.getPath('userData'), 'dnaforge.db'), {
      fileMustExist: true,
      readonly: request.remove !== true,
    });
    try {
      db.pragma('busy_timeout = 5000');
      db.pragma('foreign_keys = ON');
      const rows = db
        .prepare('SELECT * FROM lims_link WHERE from_entity_id = ? OR to_entity_id = ? ORDER BY id')
        .all(request.primerId, request.primerId) as Array<Record<string, unknown>>;
      if (rows.some((row) => typeof row.id !== 'string' || !row.id.startsWith('e2e3346-link-')))
        throw new Error('Refusing to modify a relationship outside the synthetic fixture.');
      if (request.remove)
        db.prepare('DELETE FROM lims_link WHERE from_entity_id = ? OR to_entity_id = ?').run(
          request.primerId,
          request.primerId
        );
      return rows;
    } finally {
      db.close();
    }
  }, input);
}

export async function setLimsEntityProjectionRefusal(
  electronApp: ElectronApplication,
  target: { entityId: string } | 'strain' | null
): Promise<void> {
  const selected =
    target === null || target === 'strain' ? target : boundedText(target.entityId, 'entityId');
  if (
    selected !== null &&
    selected !== 'strain' &&
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(selected)
  ) {
    throw new Error('LIMS ledger oracle: entityId must be a UUID');
  }
  await electronApp.evaluate(async ({ app }, requestedTarget: string | null) => {
    await new Promise<void>((resolve) => setImmediate(resolve));
    const runtimeProcess = process as typeof process & {
      getBuiltinModule(id: string): unknown;
    };
    const moduleBuiltin = runtimeProcess.getBuiltinModule('module') as typeof import('node:module');
    const pathBuiltin = runtimeProcess.getBuiltinModule('path') as typeof import('node:path');
    const requireFromApp = moduleBuiltin.createRequire(
      pathBuiltin.join(app.getAppPath(), 'package.json')
    );
    const Database = requireFromApp('better-sqlite3') as typeof import('better-sqlite3');
    const db = new Database(pathBuiltin.join(app.getPath('userData'), 'dnaforge.db'), {
      fileMustExist: true,
    });
    try {
      db.pragma('busy_timeout = 5000');
      db.transaction(() => {
        db.exec('DROP TRIGGER IF EXISTS dnaforge_e2e_projection_refusal');
        if (requestedTarget !== null) {
          const condition =
            requestedTarget === 'strain' ? "NEW.kind = 'strain'" : `NEW.id = '${requestedTarget}'`;
          db.exec(
            `CREATE TRIGGER dnaforge_e2e_projection_refusal BEFORE INSERT ON lims_entity
             WHEN ${condition}
             BEGIN SELECT RAISE(ABORT, 'fixture projection refusal'); END`
          );
        }
      }).immediate();
    } finally {
      db.close();
    }
  }, selected);
}
