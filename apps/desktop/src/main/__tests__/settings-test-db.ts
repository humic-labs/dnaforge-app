import { sharedTableSql } from '../../shared/database-table-sql';
import { createTestDb } from './test-db';

export function createSettingsTestDb(settings: Record<string, string> = {}) {
  const db = createTestDb();
  db.exec(sharedTableSql.settings);
  const insert = db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)');
  for (const [key, value] of Object.entries(settings)) insert.run(key, value, Date.now());
  return db;
}
