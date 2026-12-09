import '../../test/fixtures/database-electron';
import { onTestFinished } from 'vitest';
import { createSchemaTestDb } from './schema-test-db';
import { toggleConversationPinnedInDb } from '../ipc/database';

export function holdFirstStoredPin(...conversationIds: string[]) {
  const database = createSchemaTestDb();
  onTestFinished(() => {
    database.close();
  });
  const insert = database.prepare(
    'INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, ?, 0, 0)'
  );
  for (const id of conversationIds) insert.run(id, id);
  const { promise, resolve } = Promise.withResolvers<void>();
  let first = true;
  return {
    toggle: async (id: string) => {
      if (first) {
        first = false;
        await promise;
      }
      return toggleConversationPinnedInDb(database, id);
    },
    release: resolve,
    pinned: (id: string) =>
      database.prepare('SELECT pinned FROM conversations WHERE id = ?').pluck().get(id),
  };
}
