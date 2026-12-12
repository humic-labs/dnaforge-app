// @electron-lane linux
import { readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './electron-fixtures';
import { setNotebookProjectionDivergence } from './helpers/search-native-fixture-oracles';

type PageRow = { id: string; title: string; content: string };

async function pageRecord(page: Page, title: string): Promise<PageRow> {
  const rows = await page.evaluate(
    (name) =>
      window.electronAPI.db.select<PageRow[]>(
        'SELECT id,title,content FROM pages WHERE title = ?',
        [name]
      ),
    title
  );
  expect(rows).toHaveLength(1);
  return rows[0];
}

async function reconcileStrictly(page: Page, root: string): Promise<void> {
  await page.evaluate(async (workspaceRoot) => {
    const bridge = window.__test;
    if (!bridge?.reconcileWorkspaceRootForTest)
      throw new Error('Native workspace reconciliation is unavailable.');
    await bridge.reconcileWorkspaceRootForTest(workspaceRoot);
  }, root);
}

function editSavedMarkdownPreservingTime(path: string, before: string, after: string): string {
  const source = readFileSync(path, 'utf8');
  expect(source).toContain(before);
  const stat = statSync(path);
  const changed = source.replace(before, after);
  writeFileSync(path, changed);
  utimesSync(path, stat.atime, stat.mtime);
  expect(Math.abs(statSync(path).mtimeMs - stat.mtimeMs)).toBeLessThan(1);
  return changed;
}

test('preserved-time notebook edits converge; genuine file/app divergence stays visible and blocks required completion', async ({
  page,
  electronApp,
  workspace,
}) => {
  test.setTimeout(120_000);
  const failures: string[] = [];
  page.on('pageerror', (error) => failures.push(error.message));
  page.on('console', (message) => {
    if (
      message.type() === 'error' &&
      /entity.?reconcile|No handler|notebook registration failed/i.test(message.text())
    ) {
      failures.push(message.text());
    }
  });
  const title = 'Content convergence';
  const originalBody = 'Common file and app content';
  const fileBody = 'External edit with original timestamp';
  const appBody = 'Independent application edit';
  const divergentBody = 'Independent saved file edit';
  const markdownPath = join(workspace.dir, title, `${title}.md`);

  await page.evaluate(
    async ({ root, name }) => {
      const bridge = window.__test;
      if (!bridge?.createNotebookArtifact)
        throw new Error('Native notebook creation is unavailable.');
      await bridge.createNotebookArtifact({
        workspaceRoot: root,
        parentPath: root,
        artifactTitle: name,
        artifactFileName: name,
      });
    },
    { root: workspace.dir, name: title }
  );
  await page.locator('.ProseMirror').click();
  await page.keyboard.type(originalBody);
  await expect.poll(() => readFileSync(markdownPath, 'utf8')).toContain(originalBody);
  await reconcileStrictly(page, workspace.dir);
  const before = await pageRecord(page, title);
  expect(before.content).toContain(originalBody);

  editSavedMarkdownPreservingTime(markdownPath, originalBody, fileBody);
  await page.reload();
  await expect(page.getByTestId('files-button')).toBeVisible();
  await expect.poll(async () => (await pageRecord(page, title)).content).toContain(fileBody);
  const afterFileEdit = await pageRecord(page, title);
  expect(afterFileEdit.id).toBe(before.id);
  expect(readFileSync(markdownPath, 'utf8')).toContain(fileBody);

  const appContent = afterFileEdit.content.replace(fileBody, appBody);
  await setNotebookProjectionDivergence(electronApp, {
    workspaceRoot: workspace.dir,
    entityId: before.id,
    expectedContent: afterFileEdit.content,
    content: appContent,
  });
  const divergentBytes = editSavedMarkdownPreservingTime(markdownPath, fileBody, divergentBody);
  await page.reload();
  await expect(page.getByTestId('files-button')).toBeVisible();
  await expect(
    page.getByTestId('toast-warning').filter({
      hasText:
        /Content convergence.*differs from the application copy.*Both versions are retained/i,
    })
  ).toBeVisible();
  expect((await pageRecord(page, title)).content).toBe(appContent);
  expect(readFileSync(markdownPath, 'utf8')).toBe(divergentBytes);
  await expect(reconcileStrictly(page, workspace.dir)).rejects.toThrow(
    /unresolved content conflict/i
  );
  expect((await pageRecord(page, title)).content).toBe(appContent);
  expect(readFileSync(markdownPath, 'utf8')).toBe(divergentBytes);
  expect(failures).toEqual([]);
});
