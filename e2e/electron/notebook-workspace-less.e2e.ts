// @electron-lane linux
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import type { Page } from '@playwright/test';

import { expect, test as base } from './electron-fixtures';
import {
  buildNotebookPackageDocument,
  buildNotebookPackageMetadata,
  notebookPackagePaths,
  serializeNotebookPackageDocument,
  serializeNotebookPackageMetadata,
} from '../../apps/desktop/src/db/notebook-package';
import { serializeNotebookMarkdown } from '../../apps/desktop/src/db/notebook-markdown-codec';
import type { JSONContent } from '@tiptap/core';
import type { DocumentOpenResult } from '../../apps/desktop/src/features/canvas/public/document-presentation';

const NOTEBOOK_ID = 'e2e2998-workspace-less-notebook';
const NOTEBOOK_TITLE = 'Workspace-less notebook';
const ORIGINAL_BODY = 'Original workspace-less content';
const EDITED_BODY = 'saved without choosing a workspace';

const test = base.extend({
  page: async ({ electronApp }, use) => {
    const page = await electronApp.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await page.waitForSelector('[data-testid="files-button"]', { timeout: 20_000 });
    await use(page);
  },
});

test.use({ startupMode: 'empty-e2e' });

type TestBridge = {
  getPageStore(): {
    refreshNewPages(): Promise<number>;
    savePage(id: string, content: JSONContent): Promise<string | undefined>;
  };
  openWorkspaceDocumentForTest(input: { path: string; label: string }): Promise<DocumentOpenResult>;
  getCanvasStore(): {
    openWithSmartPlacement(type: 'page', entityId: string, label: string): unknown;
  };
  mountFolderInPlace(path: string): Promise<void>;
};

async function selectRows<T>(page: Page, sql: string, params: unknown[] = []): Promise<T[]> {
  return page.evaluate(({ query, values }) => window.electronAPI.db.select<T[]>(query, values), {
    query: sql,
    values: params,
  });
}

test('keeps a workspace-less notebook silent, editable, and unassigned', async ({
  page,
  workspace,
}) => {
  test.setTimeout(120_000);

  await page.evaluate(
    async ({ id, title, body }) => {
      await window.electronAPI.db.mutateLegacyNotebookPage({
        operation: 'create',
        id,
        title,
        content: {
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: body }] }],
        },
        updatedAt: Date.now(),
        expectedProjectionFingerprint: null,
      });

      const bridge = window.__test as unknown as TestBridge;
      await bridge.getPageStore().refreshNewPages();
      bridge.getCanvasStore().openWithSmartPlacement('page', id, title);
    },
    { id: NOTEBOOK_ID, title: NOTEBOOK_TITLE, body: ORIGINAL_BODY }
  );

  await expect(page.getByRole('tab', { name: NOTEBOOK_TITLE })).toBeVisible({ timeout: 15_000 });
  const editor = page.locator('.ProseMirror');
  await expect(editor).toContainText(ORIGINAL_BODY);

  await editor.click();
  await page.keyboard.press('End');
  await page.keyboard.insertText(` ${EDITED_BODY}`);
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
  await expect
    .poll(
      async () =>
        (
          await selectRows<{ content: string }>(page, 'SELECT content FROM pages WHERE id = ?', [
            NOTEBOOK_ID,
          ])
        )[0]?.content ?? '',
      { timeout: 15_000, message: 'the workspace-less edit never reached SQLite' }
    )
    .toContain(EDITED_BODY);
  await expect(page.getByText('Unsaved changes', { exact: true })).toHaveCount(0);

  await page.evaluate(async (workspaceRoot) => {
    const bridge = window.__test as unknown as TestBridge;
    const reconciled = new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(() => {
        window.removeEventListener('waypoint:workspace-reconciled', onReconciled);
        reject(new Error(`Workspace reconcile did not complete for ${workspaceRoot}`));
      }, 45_000);
      const onReconciled = (event: Event) => {
        if ((event as CustomEvent).detail?.workspaceRoot !== workspaceRoot) return;
        window.clearTimeout(timeout);
        window.removeEventListener('waypoint:workspace-reconciled', onReconciled);
        resolve();
      };
      window.addEventListener('waypoint:workspace-reconciled', onReconciled);
    });
    await bridge.mountFolderInPlace(workspaceRoot);
    await reconciled;
  }, workspace.dir);

  const migrationNotice = page.locator('[data-testid="toast-stack-item"]').filter({
    hasText:
      /older notebook|need(?:s)? a workspace|finish migration|migration.*(?:retry|attention)/i,
  });
  await expect(migrationNotice).toHaveCount(0);

  const survivingRows = await selectRows<{ title: string; content: string }>(
    page,
    'SELECT title, content FROM pages WHERE id = ?',
    [NOTEBOOK_ID]
  );
  expect(survivingRows).toHaveLength(1);
  expect(survivingRows[0].title).toBe(NOTEBOOK_TITLE);
  expect(survivingRows[0].content).toContain(EDITED_BODY);
  expect(
    await selectRows<{ id: string }>(
      page,
      'SELECT id FROM catalog_entities WHERE id = ? OR id LIKE ?',
      [NOTEBOOK_ID, `%::${NOTEBOOK_ID}`]
    )
  ).toEqual([]);
  expect(existsSync(join(workspace.dir, NOTEBOOK_TITLE))).toBe(false);
});

for (const kind of ['package', 'legacy'] as const) {
  test(`existing loose ${kind} notebook opens read-only without acquiring a project owner`, async ({
    page,
    workspace,
  }) => {
    const id = `e2e3661-loose-${kind}`;
    const title = `Loose ${kind} notebook`;
    const content: JSONContent = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: ORIGINAL_BODY }] }],
    };
    const path = join(workspace.dir, kind === 'package' ? title : `${title}.wpnote.json`);
    const sources: string[] = [];
    if (kind === 'legacy') {
      writeFileSync(
        path,
        serializeNotebookPackageDocument(
          buildNotebookPackageDocument({
            id,
            title,
            content,
          })
        )
      );
      sources.push(path);
    } else {
      const paths = notebookPackagePaths(path);
      const serialized = serializeNotebookMarkdown({
        identity: { id, title, formatVersion: 2 },
        content,
      });
      const metadata = buildNotebookPackageMetadata({ id, title, markdownFileName: `${title}.md` });
      mkdirSync(paths.metaDir, { recursive: true });
      writeFileSync(paths.metaPath, serializeNotebookPackageMetadata(metadata));
      writeFileSync(paths.markdownPath, serialized.markdown);
      sources.push(paths.metaPath, paths.markdownPath);
      for (const payload of serialized.payloads) {
        const payloadPath = join(path, payload.relativePath);
        mkdirSync(dirname(payloadPath), { recursive: true });
        writeFileSync(payloadPath, payload.content);
        sources.push(payloadPath);
      }
    }
    const hashes = () =>
      sources.map((source) => ({
        path: source,
        sha256: createHash('sha256').update(readFileSync(source)).digest('hex'),
      }));
    const originalHashes = hashes();
    const ownersBefore = await selectRows(page, 'SELECT id,path FROM workspaces ORDER BY id');
    const opened = await page.evaluate(
      async (input) => {
        const bridge = window.__test as unknown as TestBridge;
        return bridge.openWorkspaceDocumentForTest(input);
      },
      { path, label: title }
    );
    expect(opened).toMatchObject({ status: 'presented', tabType: 'page', content: 'ready' });
    await expect(
      page.getByRole('tab').filter({ has: page.getByText(title, { exact: true }) })
    ).toBeVisible();
    await expect(page.locator('.ProseMirror')).toContainText(ORIGINAL_BODY);
    const projectionBefore = await selectRows(page, 'SELECT * FROM pages WHERE id=?', [id]);
    expect(projectionBefore).toHaveLength(1);
    expect(
      await selectRows(page, 'SELECT id,workspace_id FROM catalog_entities WHERE id=?', [id])
    ).toEqual([{ id, workspace_id: null }]);
    expect(
      await selectRows(
        page,
        "SELECT entity_id,workspace_id,path FROM catalog_entity_files WHERE entity_id=? AND status='current'",
        [id]
      )
    ).toEqual([{ entity_id: id, workspace_id: null, path }]);
    expect(
      await selectRows(
        page,
        'SELECT entity_id,workspace_key FROM entity_projection_sources WHERE entity_id=?',
        [id]
      )
    ).toEqual([{ entity_id: id, workspace_key: 'unbound' }]);
    const failure = await page.evaluate(
      async ({ id, body }) => {
        const bridge = window.__test as unknown as TestBridge;
        try {
          await bridge.getPageStore().savePage(id, {
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: body }] }],
          });
          return null;
        } catch (error) {
          return error instanceof Error ? error.message : String(error);
        }
      },
      { id, body: EDITED_BODY }
    );
    expect(failure).toContain('PAGE_WORKSPACE_OWNER_INVALID');
    expect(hashes()).toEqual(originalHashes);
    expect(await selectRows(page, 'SELECT * FROM pages WHERE id=?', [id])).toEqual(
      projectionBefore
    );
    expect(await selectRows(page, 'SELECT id,path FROM workspaces ORDER BY id')).toEqual(
      ownersBefore
    );
    await expect(page.locator('.ProseMirror')).toContainText(ORIGINAL_BODY);
  });
}
