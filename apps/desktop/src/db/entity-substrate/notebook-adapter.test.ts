import '../../test/fixtures/database-electron';
import { useProjectionTestStorage } from '../../main/__tests__/projection-test-storage';
import { mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { insertWorkspaceRow } from '../../main/__tests__/test-db';
import { replaceNotebookProjectionFromFileInMain } from '../../main/notebook-projection-authority';
import { settleEntityProjectionSourceInMain } from '../../main/entity-projection-receipts';
import type { NotebookProjectionFromFileInput } from '../../shared/notebook-projection';
import type { SettleEntityProjectionSourceInput } from '../../shared/entity-projection-source';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const storage = useProjectionTestStorage();
vi.mock('../../platform', () => ({
  platform: () => ({
    db: {
      select: storage.select,
      replaceNotebookProjection: (input: NotebookProjectionFromFileInput) =>
        replaceNotebookProjectionFromFileInMain(storage.db, input),
      settleEntityProjectionSource: (input: SettleEntityProjectionSourceInput) =>
        settleEntityProjectionSourceInMain(storage.db, input),
    },
  }),
}));

import {
  serializeNotebookPackageDocument,
  type NotebookPackageDocument,
} from '../notebook-package';
import { reconcileEntityFile } from './adapter';
import { notebookEntityAdapter } from './notebook-adapter';

let ctx: { workspaceRoot: string; workspaceScope: string };
let metaPath: string;
const pageId = 'project::p1';
function notebookFile(id: string, title: string, body: string): string {
  const doc: NotebookPackageDocument = {
    schema: 'waypoint.notebook.v1',
    kind: 'notebook',
    id,
    title,
    storage: { type: 'database', table: 'pages', id },
    content: {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: body }] }],
    },
  } as NotebookPackageDocument;
  const bytes = serializeNotebookPackageDocument(doc);
  writeFileSync(metaPath, bytes);
  const timestamp = new Date(100);
  utimesSync(metaPath, timestamp, timestamp);
  return bytes;
}

beforeEach(() => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'notebook-adapter-'));
  ctx = { workspaceRoot, workspaceScope: 'project' };
  const directory = join(workspaceRoot, 'notebooks', 'N', '.forge');
  mkdirSync(directory, { recursive: true });
  metaPath = join(directory, 'notebook.json');
  const workspaceId = insertWorkspaceRow(storage.db, 'Project', workspaceRoot, 1, {
    repo_uuid: ctx.workspaceScope,
  }).lastInsertRowid;
  storage.db.prepare(
    `INSERT INTO catalog_entities(id, type, name, locator, storage_type, workspace_id, created_at, updated_at)
     VALUES (?, 'notebook', 'N', ?, 'file', ?, 1, 1)`
  ).run(pageId, `entity://page/${pageId}`, workspaceId);
  storage.db.prepare(
    `INSERT INTO catalog_entity_files(id, entity_id, workspace_id, path, file_kind, status, created_at, updated_at)
     VALUES ('notebook-file', ?, ?, ?, 'waypoint-notebook', 'current', 1, 1)`
  ).run(pageId, workspaceId, join(workspaceRoot, 'notebooks', 'N'));
});
afterEach(() => rmSync(ctx.workspaceRoot, { recursive: true, force: true }));

describe('notebook entity adapter', () => {
  it('claims .forge/notebook.json and legacy .wpnote.json paths', () => {
    expect(notebookEntityAdapter.matchesPath('/ws/x/.forge/notebook.json')).toBe(true);
    expect(notebookEntityAdapter.matchesPath('/ws/old.wpnote.json')).toBe(true);
    expect(notebookEntityAdapter.matchesPath('/ws/seq.gb')).toBe(false);
  });

  it('projects a file into the pages table (created), then reads it back in-sync', async () => {
    const r1 = await reconcileEntityFile(
      notebookEntityAdapter,
      notebookFile('p1', 'Title', 'hello'),
      metaPath,
      100,
      ctx
    );
    expect(r1.outcome).toBe('created');
    expect(storage.readPage(pageId)?.title).toBe('Title');
    const r2 = await reconcileEntityFile(
      notebookEntityAdapter,
      notebookFile('p1', 'Title', 'hello'),
      metaPath,
      200,
      ctx
    );
    expect(r2.outcome).toBe('in-sync');
  });

  it('refreshes a pages row after a file-only edit with a preserved timestamp', async () => {
    await reconcileEntityFile(
      notebookEntityAdapter,
      notebookFile('p1', 'Old', 'old'),
      metaPath,
      100,
      ctx
    );
    const originalMtime = statSync(metaPath).mtimeMs;
    const r = await reconcileEntityFile(
      notebookEntityAdapter,
      notebookFile('p1', 'New', 'fresh'),
      metaPath,
      100,
      ctx
    );
    expect(statSync(metaPath).mtimeMs).toBe(originalMtime);
    expect(r.outcome).toBe('updated-from-file');
    expect(storage.readPage(pageId)?.title).toBe('New');
    expect(JSON.parse(storage.readPage(pageId)!.content)).toMatchObject({
      content: [{ content: [{ text: 'fresh' }] }],
    });
  });

  it('does NOT clobber a pages row edited in-app but not yet mirrored to the file', async () => {
    storage.seedPage({
      id: pageId,
      title: 'In-app edit',
      content: JSON.stringify({
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'unsynced' }] }],
      }),
      created_at: 10,
      updated_at: 900,
    });
    const r = await reconcileEntityFile(
      notebookEntityAdapter,
      notebookFile('p1', 'Stale file', 'oldfile'),
      metaPath,
      300,
      ctx
    );
    expect(r.outcome).toBe('conflict');
    expect(storage.readPage(pageId)?.title).toBe('In-app edit');
  });

  it('detects a file-only TITLE change (fingerprint covers title, not content alone)', async () => {
    storage.seedPage({
      id: pageId,
      title: 'Old Title',
      content: JSON.stringify({
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'same' }] }],
      }),
      created_at: 10,
      updated_at: 100,
    });
    await reconcileEntityFile(
      notebookEntityAdapter,
      notebookFile('p1', 'Old Title', 'same'),
      metaPath,
      100,
      ctx
    );
    const r = await reconcileEntityFile(
      notebookEntityAdapter,
      notebookFile('p1', 'New Title', 'same'),
      metaPath,
      500,
      ctx
    );
    expect(r.outcome).toBe('updated-from-file');
    expect(storage.readPage(pageId)?.title).toBe('New Title');
  });

  it('PARITY: drop the projection, rebuild from the file → identical row (rebuildable-from-files invariant)', async () => {
    const file = notebookFile('p1', 'Parity', 'content-body');
    await reconcileEntityFile(notebookEntityAdapter, file, metaPath, 100, ctx);
    const before = storage.readPage(pageId)!;
    storage.db.prepare('DELETE FROM pages WHERE id=?').run(pageId);
    await reconcileEntityFile(notebookEntityAdapter, file, metaPath, 100, ctx);
    const after = storage.readPage(pageId)!;
    expect(after.title).toBe(before.title);
    expect(after.content).toBe(before.content);
  });
});
