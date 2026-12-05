import { ensureSchema } from '../schema';
import { createTestDb } from './test-db';

export function createSchemaTestDb() {
  const db = createTestDb();
  try {
    ensureSchema(db, ':memory:');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
