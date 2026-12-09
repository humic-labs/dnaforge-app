import { platform } from '../platform';
import { SELECT_SETTING_SQL } from '../shared/settings-sql';
import { waitForWorkspaceSyncDatabase } from './workspace-sync-retry';

export const WORKSPACE_PATH_KEY = 'current_workspace_path';

export async function readSelectedWorkspacePath(): Promise<string | null> {
  const db = platform().db;
  const rows = await waitForWorkspaceSyncDatabase(() =>
    db.select<{ value: string }[]>(SELECT_SETTING_SQL, [WORKSPACE_PATH_KEY])
  );
  return rows[0]?.value ?? null;
}

export async function findActiveWorkspacePath(path: string): Promise<string | null> {
  const db = platform().db;
  const matches = await waitForWorkspaceSyncDatabase(() =>
    db.select<{ path: string }[]>(
      'SELECT path FROM workspaces WHERE path = ? AND archived_at IS NULL AND trashed_at IS NULL',
      [path]
    )
  );
  return matches.length === 1 ? matches[0].path : null;
}

export async function persistSelectedWorkspacePath(path: string | null): Promise<void> {
  const db = platform().db;
  if (path === null) {
    await waitForWorkspaceSyncDatabase(() =>
      db.execute('DELETE FROM "settings" WHERE "settings"."key" = ?', [WORKSPACE_PATH_KEY])
    );
  } else {
    const updatedAt = Math.floor(Date.now() / 1000);
    await waitForWorkspaceSyncDatabase(() =>
      db.execute(
        'INSERT INTO "settings" ("key", "value", "updated_at") VALUES (?, ?, ?) ' +
          'ON CONFLICT ("settings"."key") DO UPDATE SET "value" = ?, "updated_at" = ?',
        [WORKSPACE_PATH_KEY, path, updatedAt, path, updatedAt]
      )
    );
  }
}
