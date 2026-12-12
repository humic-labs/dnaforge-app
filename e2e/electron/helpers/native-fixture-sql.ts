import { randomUUID } from 'node:crypto';
import type { ElectronApplication } from '@playwright/test';

export type NativeFixtureStatement = {
  sql: string;
  params?: Array<string | number | null>;
};

export async function runNativeFixtureStatements(
  electronApp: Pick<ElectronApplication, 'evaluate'>,
  statements: NativeFixtureStatement[]
): Promise<number[]> {
  return electronApp.evaluate(async ({ app }, statements) => {
    await new Promise<void>((resolve) => setImmediate(resolve));
    const runtime = process as typeof process & { getBuiltinModule(id: string): unknown };
    const { createRequire } = runtime.getBuiltinModule('module') as typeof import('node:module');
    const { join } = runtime.getBuiltinModule('path') as typeof import('node:path');
    const Database = createRequire(join(app.getAppPath(), 'package.json'))(
      'better-sqlite3'
    ) as typeof import('better-sqlite3');
    const db = new Database(join(app.getPath('userData'), 'dnaforge.db'), {
      fileMustExist: true,
    });
    try {
      db.pragma('busy_timeout = 5000');
      db.pragma('foreign_keys = ON');
      return db
        .transaction(() =>
          statements.map(({ sql, params }) => db.prepare(sql).run(...(params ?? [])).changes)
        )
        .immediate();
    } finally {
      db.close();
    }
  }, statements);
}

export type WorkspaceSyncRoleFixture = (
  | { workspaceId: number; workspaceRoot?: never }
  | { workspaceRoot: string; workspaceId?: never }
) & {
  role: 'viewer' | 'editor' | null;
  ownerAccountId?: string;
  sharedWithOthers?: boolean;
};

export async function setWorkspaceSyncRoleFixture(
  electronApp: Pick<ElectronApplication, 'evaluate'>,
  input: WorkspaceSyncRoleFixture
): Promise<void> {
  const byId = input.workspaceId !== undefined;
  if (byId && (!Number.isSafeInteger(input.workspaceId) || input.workspaceId <= 0))
    throw new Error('The workspace sync role fixture requires an exact native workspace owner.');
  const owner = byId ? input.workspaceId : input.workspaceRoot;
  const ownerWhere = byId ? 'id = ?' : 'path = ?';
  const ownerId = `(SELECT id FROM workspaces WHERE ${ownerWhere})`;
  if (owner === undefined)
    throw new Error('The workspace sync role fixture requires a workspace owner.');
  if (input.role === null) {
    await runNativeFixtureStatements(electronApp, [
      {
        sql: `DELETE FROM workspace_sync_bindings WHERE workspace_id = ${ownerId}`,
        params: [owner],
      },
    ]);
    return;
  }
  const [updated, inserted] = await runNativeFixtureStatements(electronApp, [
    {
      sql: `UPDATE workspace_sync_bindings SET access_role = ? WHERE workspace_id = ${ownerId}`,
      params: [input.role, owner],
    },
    {
      sql: `INSERT INTO workspace_sync_bindings (
          workspace_id, workspace_uuid, owner_account_id, remote_workspace_id, enabled,
          access_role, access_source, shared_with_others, created_at, updated_at
        ) SELECT id, repo_uuid, ?, ?, 0, ?, 'direct', ?, 1, 1
          FROM workspaces
          WHERE ${ownerWhere} AND repo_uuid IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM workspace_sync_bindings WHERE workspace_id = workspaces.id
            )`,
      params: [
        input.ownerAccountId ?? randomUUID(),
        randomUUID(),
        input.role,
        input.sharedWithOthers ? 1 : 0,
        owner,
      ],
    },
  ]);
  if (updated + inserted !== 1)
    throw new Error(
      `The workspace sync role fixture has no native workspace with a canonical UUID: ${owner}`
    );
}
