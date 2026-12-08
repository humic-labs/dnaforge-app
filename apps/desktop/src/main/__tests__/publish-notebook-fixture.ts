import type { SerializablePublishNotebookPackageInput } from '../../db/notebook-package-migration';
import { publishNotebookPackageV2InMain as publish } from '../notebook-package-authority';
import { ensureSchema } from '../schema';
import { createTestDb, insertWorkspaceRow } from './test-db';

export async function publishNotebookPackageV2InMain(
  input: SerializablePublishNotebookPackageInput,
  assertCurrent?: () => void
) {
  const db = createTestDb();
  try {
    ensureSchema(db, ':memory:');
    insertWorkspaceRow(db, 'Fixture', input.workspaceRoot, 1);
    return await publish(input, assertCurrent, db);
  } finally {
    db.close();
  }
}
