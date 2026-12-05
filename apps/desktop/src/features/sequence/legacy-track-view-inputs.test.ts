import { describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { resolve } from 'node:path';
import type { TrackViewDocument } from '../../shared/track-view';
import { legacyTrackViewInputIds, resolveRecordedInputIds } from './legacy-track-view-inputs';

const mock = vi.hoisted(() => ({ select: vi.fn(), exists: vi.fn(), readTextFile: vi.fn() }));
vi.mock('../../platform', () => ({ platform: () => ({ db: { select: mock.select }, fs: mock }) }));
vi.mock('../../db/workspace-catalog', () => ({ getCurrentSequenceFileForDocumentId: vi.fn() }));
describe('recorded track view input identity', () => {
  it('resolves only unique live identities within the owning project and rejects a reused path with different bytes', async () => {
    const db = new Database(':memory:', {
      nativeBinding: resolve('src/main/__tests__/__fixtures__/better_sqlite3_node.node'),
    });
    try {
      db.exec(`
        CREATE TABLE workspaces (id INTEGER, path TEXT, archived_at INTEGER, trashed_at INTEGER);
        CREATE TABLE catalog_entities (id TEXT, workspace_id INTEGER, type TEXT,status TEXT);
        CREATE TABLE catalog_entity_files (entity_id TEXT,path TEXT,workspace_id INTEGER,content_hash TEXT,sequence_fingerprint TEXT,status TEXT);
        INSERT INTO workspaces VALUES (1,'/p',NULL,NULL),(2,'/else',NULL,NULL);
        INSERT INTO catalog_entities VALUES ('A',1,'trace','active'),('B',1,'trace','active'),('else',2,'trace','active');
        INSERT INTO catalog_entity_files VALUES ('A','/p/a.ab1',1,'sha256:X',NULL,'current'),('B','/p/b.ab1',1,'sha256:X',NULL,'current'),('else','/else/b.ab1',2,'sha256:Y',NULL,'current');
      `);
      mock.select.mockImplementation(async (sql, params) => db.prepare(sql).all(...params));
      expect(
        await resolveRecordedInputIds('/p', [
          { hash: 'sha256:X' },
          { hash: 'sha256:Y' },
          { path: '/p/a.ab1', hash: 'sha256:Z' },
          { path: '/other/a.ab1' },
        ])
      ).toEqual([]);
      expect(mock.select).toHaveBeenCalledTimes(1);
      expect(await resolveRecordedInputIds('/p', [{ path: '/p/a.ab1', hash: 'sha256:X' }])).toEqual(
        ['A']
      );
      db.exec("UPDATE catalog_entity_files SET status='missing' WHERE entity_id='B'");
      expect(await resolveRecordedInputIds('/p', [{ hash: 'sha256:X' }])).toEqual(['A']);
      mock.exists.mockResolvedValue(false);
      const doc = {
        sequenceView: {
          reference: { kind: 'import-source-sequence', sourcePath: '/p/ref.gb' },
          attachments: [{ id: 'unrelated-view-id', path: 'a.ab1' }],
        },
      } as TrackViewDocument;
      expect(await legacyTrackViewInputIds(doc, '/p')).toEqual(['A']);
      expect(
        await legacyTrackViewInputIds({ ...doc, state: {} as TrackViewDocument['state'] }, '/p')
      ).toEqual([]);
    } finally {
      db.close();
    }
  });
});
