import { afterAll, beforeEach, vi } from 'vitest';
import { createFileTestDb } from '../../main/__tests__/test-db';
import { SELECT_SETTING_SQL, UPSERT_SETTING_SQL } from '../../shared/settings-sql';

const profile = createFileTestDb('settings-panel');
profile.db.exec(
  'CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)'
);

export const settingsDatabase = {
  select: async (sql: string, parameters: unknown[]) => profile.db.prepare(sql).all(...parameters),
  execute: vi.fn(async (sql: string, parameters: unknown[]) =>
    profile.db.prepare(sql).run(...parameters)
  ),
};

export function seedSetting(key: string, value: string) {
  profile.db.prepare(UPSERT_SETTING_SQL).run(key, value, Date.now());
}

export function savedSetting(key: string) {
  return profile.db.prepare(SELECT_SETTING_SQL).get(key);
}

beforeEach(() => {
  profile.db.exec('DELETE FROM settings');
  settingsDatabase.execute.mockClear();
});
afterAll(profile.cleanup);
