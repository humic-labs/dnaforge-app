import type { ElectronApplication } from '@playwright/test';
import { isAbsolute } from 'node:path';

type WorkspaceIdentityFixture = {
  workspaceId: number;
  workspaceRoot: string;
  workspaceUuid: string;
};

export async function setWorkspaceIdentityFixture(
  electronApp: Pick<ElectronApplication, 'evaluate'>,
  input: WorkspaceIdentityFixture
): Promise<void> {
  if (
    !Number.isSafeInteger(input.workspaceId) ||
    input.workspaceId <= 0 ||
    !isAbsolute(input.workspaceRoot) ||
    input.workspaceRoot.includes('\0') ||
    input.workspaceRoot.length > 4096 ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(input.workspaceUuid)
  )
    throw new Error('The workspace identity fixture requires an exact native workspace owner.');
  await electronApp.evaluate(async ({ app }, fixture) => {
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
      db.transaction(() => {
        const updated = db
          .prepare('UPDATE workspaces SET repo_uuid = ? WHERE id = ? AND path = ?')
          .run(fixture.workspaceUuid, fixture.workspaceId, fixture.workspaceRoot);
        if (updated.changes !== 1)
          throw new Error('The workspace identity fixture has no unique native workspace owner.');
        const row = db
          .prepare('SELECT repo_uuid FROM workspaces WHERE id = ? AND path = ?')
          .get(fixture.workspaceId, fixture.workspaceRoot) as { repo_uuid: string };
        if (row.repo_uuid !== fixture.workspaceUuid)
          throw new Error('The native workspace identity fixture was not persisted.');
      }).immediate();
    } finally {
      db.close();
    }
  }, input);
}

export async function nativeWorkspaceSchemaVersionFixture(
  electronApp: Pick<ElectronApplication, 'evaluate'>,
  schemaVersion?: number
): Promise<number> {
  if (
    schemaVersion !== undefined &&
    (!Number.isSafeInteger(schemaVersion) || schemaVersion < 0 || schemaVersion > 2147483647)
  )
    throw new Error('The native schema fixture requires a valid SQLite schema version.');
  return electronApp.evaluate(async ({ app }, version) => {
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
      if (version !== undefined) db.pragma(`user_version = ${version}`);
      return db.pragma('user_version', { simple: true }) as number;
    } finally {
      db.close();
    }
  }, schemaVersion);
}
