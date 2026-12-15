// @electron-lane linux
import { basename, relative } from 'node:path';

import { expect, fileTreeItemByName, test } from './electron-fixtures';

async function enterSequenceEditMode(page: import('playwright').Page): Promise<void> {
  const canvas = page.locator('[data-testid="sequence-viewer-container"] canvas').first();
  const box = await canvas.boundingBox();
  if (!box) throw new Error('Sequence canvas bounding box was unavailable');

  for (const y of [30, 50, 70, 90, 110, 130, 150, 170, 200, 230, 260, 300, 340, 380]) {
    if (y >= box.height) continue;
    await canvas.click({ position: { x: 200, y }, button: 'right', force: true });
    const editItem = page.getByText('Edit Sequence', { exact: true });
    if (await editItem.isVisible().catch(() => false)) {
      await editItem.click();
      await expect(page.getByTestId('edit-mode-bar')).toBeVisible({ timeout: 5_000 });
      return;
    }
    await page.keyboard.press('Escape');
    await editItem.waitFor({ state: 'hidden', timeout: 1_000 }).catch(() => undefined);
  }

  throw new Error('Could not enter sequence edit mode');
}

test('shared workspace session preserves Electron native file authority', async ({
  page,
  workspace,
}) => {
  const fileName = basename(workspace.gbFile);
  const relativePath = relative(workspace.dir, workspace.gbFile).replaceAll('\\', '/');
  const originalContent = workspace.readFile();
  const sessionErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', (message) => {
    if (
      message.type() === 'error' &&
      /WorkspaceSession|LOCAL_WORKSPACE_CONFLICT/u.test(message.text())
    ) {
      sessionErrors.push(message.text());
    }
  });
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await fileTreeItemByName(page, fileName).dblclick();
  await expect(page.getByTestId('sequence-viewer-container')).toBeVisible({ timeout: 10_000 });

  const application = page.locator('[data-workspace-session-runtime="electron"]');
  await expect(application).toHaveAttribute('data-workspace-session-phase', 'idle');
  await expect(application).toHaveAttribute('data-workspace-session-workspace-id', workspace.dir);
  await expect(application).toHaveAttribute('data-workspace-session-active-file', relativePath);
  await expect(application).toHaveAttribute('data-workspace-session-open-file-count', '1');
  const acceptedRevisionBefore = await application.getAttribute(
    'data-workspace-session-revision-id'
  );
  expect(acceptedRevisionBefore).toBeTruthy();

  await expect
    .poll(() =>
      page.evaluate(() => {
        const documentId = window.__test!.getLoadedSequences().activeDocumentId;
        const store = window.__test!.getSequenceStore();
        return Boolean(
          documentId &&
          !store.isLoading(documentId) &&
          store.sequenceVersions[documentId] !== undefined
        );
      })
    )
    .toBe(true);
  await enterSequenceEditMode(page);
  const canvas = page.locator('[data-testid="sequence-viewer-container"] canvas').first();
  await canvas.click({ position: { x: 100, y: 50 }, force: true });
  await page.keyboard.type('ATCG');
  await page.getByTestId('edit-mode-save-btn').click();
  await expect(page.getByTestId('edit-mode-bar')).not.toBeVisible({ timeout: 10_000 });

  await expect
    .poll(() => application.getAttribute('data-workspace-session-revision-id'), {
      timeout: 15_000,
      message: 'shared session should accept the native save revision',
    })
    .not.toBe(acceptedRevisionBefore);
  await expect
    .poll(() => workspace.readFile(), {
      timeout: 15_000,
      message: 'native save should replace the authoritative file bytes on disk',
    })
    .not.toBe(originalContent);
  await expect
    .poll(() => workspace.git('status --porcelain'), {
      timeout: 15_000,
      message: 'native save should finish its always-committed Git transaction',
    })
    .not.toContain(fileName);
  expect(workspace.git('log --oneline')).toContain('Auto-save');
  expect(sessionErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});
