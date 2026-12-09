import { afterEach, beforeEach } from 'vitest';
import type { SettleEntityProjectionSourceInput } from '../../shared/entity-projection-source';
import { writeEntityProjectionReceiptInDb } from '../entity-projection-receipt-store';
import { createSchemaTestDb } from './schema-test-db';

type Page = { id: string; title: string; content: string; updated_at: number };

export function useProjectionTestStorage() {
  let db: ReturnType<typeof createSchemaTestDb>;
  beforeEach(() => {
    db = createSchemaTestDb();
  });
  afterEach(() => db.close());

  return {
    get db() {
      return db;
    },
    select: async (sql: string, parameters: unknown[]) => db.prepare(sql).all(...parameters),
    settleReceipt: async ({ key, fingerprint }: SettleEntityProjectionSourceInput) =>
      writeEntityProjectionReceiptInDb(db, key, fingerprint),
    readPage(id: string) {
      return db.prepare('SELECT id,title,content,updated_at FROM pages WHERE id=?').get(id) as
        | Page
        | undefined;
    },
    seedPage(page: Page & { created_at?: number }) {
      db.prepare(
        'INSERT OR REPLACE INTO pages(id,title,content,created_at,updated_at) VALUES(?,?,?,?,?)'
      ).run(page.id, page.title, page.content, page.created_at ?? page.updated_at, page.updated_at);
    },
  };
}
