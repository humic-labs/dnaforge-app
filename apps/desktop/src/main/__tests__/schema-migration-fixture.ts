import type Database from 'better-sqlite3';
import { expect, it } from 'vitest';
import { CURRENT_SCHEMA_VERSION, ensureSchema } from '../schema';
import { createTestDb } from './test-db';

export function historicalMigrationTest(version: number, schema: string) {
  return it.extend<{ db: Database.Database }>({
    db: async ({ task: _task }, use) => {
      const db = createTestDb();
      try {
        db.exec(schema);
        db.pragma(`user_version = ${version}`);
        await use(db);
      } finally {
        db.close();
      }
    },
  });
}

export function migrateDatabase(db: Database.Database) {
  ensureSchema(db, ':memory:');
  expect(db.pragma('user_version', { simple: true })).toBe(CURRENT_SCHEMA_VERSION);
  expect(db.pragma('foreign_key_check')).toEqual([]);
}
