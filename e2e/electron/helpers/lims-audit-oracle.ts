import type { ElectronApplication, Page } from '@playwright/test';
import type Database from 'better-sqlite3';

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

export interface LimsEntityAndHistorySnapshot {
  rows: Array<Record<string, unknown>>;
  history: Array<Record<string, unknown>>;
}

const MAX_ARGUMENT_LENGTH = 200;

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

function boundedText(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`LIMS ledger oracle: ${field} must be a non-empty string`);
  }
  if (value.length > MAX_ARGUMENT_LENGTH) {
    throw new Error(`LIMS ledger oracle: ${field} must be at most 200 characters`);
  }
  return value;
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
