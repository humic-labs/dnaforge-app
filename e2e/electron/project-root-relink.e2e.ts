// @electron-lane linux
import type { FileDocumentTarget } from '../../apps/desktop/src/shared/file-document';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect, fileTreeItemByName } from './electron-fixtures';
import {
  installOpenDialogQueue,
  restoreOpenDialog,
} from './custom-reference-import/native-open-dialog';

const name = 'Moved experiment';
const fileName = 'retained-experiment.txt';
const initial = 'Initial experiment.\n';
const saved = 'Saved before the project folder moved.\n';
const hash = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');

async function openFiles(page: Page) {
  if (!(await page.getByRole('tree', { name: 'Project files' }).isVisible()))
    await page.getByTestId('files-button').click();
}
async function manage(page: Page) {
  await openFiles(page);
  await page.getByRole('button', { name: 'Manage projects', exact: true }).click();
}

async function inspectDocument(page: Page, target: FileDocumentTarget) {
  return page.evaluate(
    (target) =>
      window.electronAPI.fs.fileDocument({
        target,
        projection: 'document',
        operation: {
          kind: 'inspect',
          offset: 0,
          limit: 2000,
          rowOffset: 0,
          rowLimit: 20,
          columnOffset: 0,
          columnLimit: 20,
        },
      }),
    target
  );
}

test('a missing project locates only its original folder and retains saved files after restart', async ({
  page,
  electronApp,
  workspace,
  relaunchElectron,
}) => {
  test.setTimeout(180_000);
  const source = join(workspace.dir, 'relink-source');
  const wrongSource = join(workspace.dir, 'wrong-relink-source');
  for (const path of [source, wrongSource]) {
    mkdirSync(path);
    writeFileSync(join(path, fileName), initial);
  }
  const [original, wrong] = await page.evaluate(
    async ({ source, wrongSource, name }) => {
      const original = await window.electronAPI.workspace.importManaged({
        sourcePath: source,
        displayName: name,
      });
      const wrong = await window.electronAPI.workspace.importManaged({
        sourcePath: wrongSource,
        displayName: 'Unrelated experiment',
      });
      await window.__test!.mountFolderInPlace(original.repoPath);
      return [original, wrong];
    },
    { source, wrongSource, name }
  );
  const readOwner = (currentPage: Page) =>
    currentPage.evaluate(async (uuid) => {
      const rows = await window.electronAPI.db.select<
        Array<{ id: number; path: string; repo_uuid: string; name: string }>
      >('SELECT id,path,repo_uuid,name FROM workspaces WHERE repo_uuid=?', [uuid]);
      return rows;
    }, original.workspaceUuid);
  const before = await readOwner(page);
  expect(before).toHaveLength(1);
  await openFiles(page);
  await fileTreeItemByName(page, fileName).dblclick();
  const editor = page.getByTestId('code-editor-content');
  await expect(editor).toContainText(initial.trim());
  await editor.fill(saved);
  await editor.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
  await expect.poll(() => readFileSync(join(original.repoPath, fileName), 'utf8')).toBe(saved);
  const document = await inspectDocument(page, { path: join(original.repoPath, fileName) });
  expect(document.content).toBe(saved);
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+w' : 'Control+w');
  await page.evaluate(async (root) => {
    await window.__test!.setWorkspaceFoldersForTest([root]);
  }, workspace.dir);
  const savedHash = hash(join(original.repoPath, fileName));
  const wrongHash = hash(join(wrong.repoPath, fileName));
  const moved = `${original.repoPath}-moved`;
  renameSync(original.repoPath, moved);
  await manage(page);
  const project = page.getByTestId(`project-switcher-row-wrap-${original.workspaceUuid}`);
  await test.info().attach('before-locate-missing-project', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await expect(project).toContainText('Missing folder');
  await expect(
    project.getByTestId(`project-switcher-row-${original.workspaceUuid}`)
  ).toBeDisabled();
  await installOpenDialogQueue(electronApp, [[wrong.repoPath], [moved]]);
  try {
    await project.getByRole('button', { name: 'Locate folder', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('different project');
    expect(await readOwner(page)).toEqual(before);
    expect(hash(join(wrong.repoPath, fileName))).toBe(wrongHash);
    expect(hash(join(moved, fileName))).toBe(savedHash);
    await test
      .info()
      .attach('wrong-project-refused', { body: await page.screenshot(), contentType: 'image/png' });
    await project.getByRole('button', { name: 'Locate folder', exact: true }).click();
    await expect(project).not.toContainText('Missing folder');
    await expect(project.getByRole('button', { name: 'Locate folder', exact: true })).toHaveCount(
      0
    );
  } finally {
    await restoreOpenDialog(electronApp);
  }
  expect(await readOwner(page)).toEqual([{ ...before[0], path: moved }]);
  await project.getByTestId(`project-switcher-row-${original.workspaceUuid}`).click();
  await expect(fileTreeItemByName(page, fileName)).toBeVisible();
  expect(await inspectDocument(page, { documentId: document.documentId })).toMatchObject({
    documentId: document.documentId,
    path: join(moved, fileName),
    content: saved,
  });
  await fileTreeItemByName(page, fileName).dblclick();
  await expect(page.getByTestId('code-editor-content')).toContainText(saved.trim());
  await test.info().attach('after-locate-original-project', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  const restarted = await relaunchElectron();
  expect(await readOwner(restarted)).toEqual([{ ...before[0], path: moved }]);
  await manage(restarted);
  await restarted.getByTestId(`project-switcher-row-${original.workspaceUuid}`).click();
  await expect(fileTreeItemByName(restarted, fileName)).toBeVisible();
  expect(await inspectDocument(restarted, { documentId: document.documentId })).toMatchObject({
    documentId: document.documentId,
    path: join(moved, fileName),
    content: saved,
  });
  await fileTreeItemByName(restarted, fileName).dblclick();
  await expect(restarted.getByTestId('code-editor-content')).toContainText(saved.trim());
  expect(hash(join(moved, fileName))).toBe(savedHash);
  expect(hash(join(wrong.repoPath, fileName))).toBe(wrongHash);
  await test.info().attach('after-restart-original-project', {
    body: await restarted.screenshot(),
    contentType: 'image/png',
  });
  await test.info().attach('root-relink-identities', {
    body: JSON.stringify(
      {
        before,
        after: await readOwner(restarted),
        documentId: document.documentId,
        savedHash,
        wrongHash,
      },
      null,
      2
    ),
    contentType: 'application/json',
  });
});
