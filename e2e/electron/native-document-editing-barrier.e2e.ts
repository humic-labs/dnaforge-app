// @electron-lane linux
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import type { ElectronApplication } from '@playwright/test';
import { test, expect, fileTreeItemByName } from './electron-fixtures';

async function probe(app: ElectronApplication, documentId: string, workspaceRoot: string) {
  return app.evaluate(
    async (_electron, input) => {
      const runtime = globalThis as typeof globalThis & {
        __waypointTest: {
          probeNativeDocumentMutationForTest(input: {
            documentId: string;
            workspaceRoot: string;
          }): Promise<{ documentId: string; sourcePath: string; display: string }>;
        };
      };
      await new Promise<void>((resolve) => setImmediate(resolve));
      return runtime.__waypointTest.probeNativeDocumentMutationForTest(input);
    },
    { documentId, workspaceRoot }
  );
}

test('native document protection refuses live unsaved edits and refreshes with all sequence views closed', async ({
  page,
  workspace,
  electronApp,
}) => {
  const before = await readFile(workspace.gbFile, 'utf8');
  await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
  await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
  const documentId = await page.evaluate(
    () => window.__test?.getLoadedSequences().activeDocumentId
  );
  if (!documentId) throw new Error('The real workspace has no sequence document identity.');

  await page.getByTestId('sequence-edit-button').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
  await page.getByTestId('sequence-canvas-interactive').click({ position: { x: 100, y: 50 } });
  await page.keyboard.type('A');
  await expect
    .poll(() => page.evaluate((id) => window.__test?.getSequenceStore().dirtyPaths[id], documentId))
    .toBe(true);
  await expect(probe(electronApp, documentId, workspace.dir)).rejects.toThrow(/unsaved/i);
  expect(await readFile(workspace.gbFile, 'utf8')).toBe(before);
  expect(
    await page.evaluate((id) => window.__test?.getSequenceStore().dirtyPaths[id], documentId)
  ).toBe(true);

  await page.getByTestId('edit-mode-discard-btn').click();
  await expect(page.getByTestId('edit-mode-bar')).not.toBeVisible();
  await page
    .locator('[role="tab"][data-tab-id]')
    .filter({ hasText: /pUC19/ })
    .locator('button')
    .click();
  await expect(page.getByTestId('sequence-viewer-container')).toHaveCount(0);
  const result = await probe(electronApp, documentId, workspace.dir);
  expect(result).toMatchObject({ documentId, display: 'refreshed' });
  expect(await readFile(result.sourcePath, 'utf8')).toBe(before);
  await expect(page.getByTestId('sequence-viewer-container')).toHaveCount(0);
});
