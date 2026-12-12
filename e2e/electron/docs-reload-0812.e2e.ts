// @electron-lane linux
import { readFileSync } from 'node:fs';

import type { ElectronApplication, Page } from '@playwright/test';

import { expect, fileTreeItemByName, resolveSequenceDocumentId, test } from './electron-fixtures';
import { getLastDialogOpts, interceptDialog, restoreDialog } from './helpers/dialog-intercept';
import { openVerifiedFileTreeDocument } from './helpers/file-tree-document';

async function triggerMenuItem(electronApp: ElectronApplication, label: string): Promise<void> {
  await electronApp.evaluate(({ Menu }, target) => {
    const find = (items: Electron.MenuItem[]): Electron.MenuItem | null => {
      for (const item of items) {
        if (item.label === target) return item;
        const match = item.submenu ? find(item.submenu.items) : null;
        if (match) return match;
      }
      return null;
    };
    const item = find(Menu.getApplicationMenu()?.items ?? []);
    if (!item) throw new Error(`Menu item not found: ${target}`);
    item.click();
  }, label);
}

async function openAndEditSequence(page: Page, filePath: string): Promise<string> {
  const fileName = filePath.split('/').pop();
  if (!fileName) throw new Error(`File name not found: ${filePath}`);
  await openVerifiedFileTreeDocument(fileTreeItemByName(page, fileName));
  await expect(page.getByTestId('sequence-loaded')).toBeVisible({ timeout: 30_000 });
  const documentId = await resolveSequenceDocumentId(page, filePath, 'registered');
  await page.getByTestId('sequence-edit-button').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
  await page.evaluate(
    ({ id }) => {
      const harness = window.__test;
      if (!harness) throw new Error('Test harness is unavailable.');
      harness.getSequenceStore().dispatchEdit(id, { type: 'SET_CURSOR', position: 5 });
    },
    { id: documentId }
  );
  const canvas = page.locator('[data-testid="sequence-viewer-container"] canvas').first();
  await canvas.click({ position: { x: 100, y: 50 }, force: true });
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
  await page.keyboard.type('TT');
  await expect
    .poll(
      () =>
        page.evaluate((id) => {
          const harness = window.__test;
          if (!harness) throw new Error('Test harness is unavailable.');
          return harness.getSequenceStore().dirtyPaths[id] === true;
        }, documentId),
      { timeout: 10_000 }
    )
    .toBe(true);
  return documentId;
}

for (const menuLabel of ['Reload', 'Force Reload'] as const) {
  test(`${menuLabel} keeps a cancelled pUC19 draft and discards it only after confirmation`, async ({
    electronApp,
    page,
    workspace,
  }) => {
    test.setTimeout(90_000);
    const savedBytes = readFileSync(workspace.gbFile);
    await openAndEditSequence(page, workspace.gbFile);

    try {
      await interceptDialog(electronApp, 0);
      await triggerMenuItem(electronApp, menuLabel);
      await expect
        .poll(() => getLastDialogOpts(electronApp), { timeout: 15_000 })
        .toMatchObject({
          title: 'Unsaved Changes',
          buttons: ['Cancel', 'Reload Without Saving', 'Save and Reload'],
        });
      await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
      expect(readFileSync(workspace.gbFile)).toEqual(savedBytes);

      await restoreDialog(electronApp);
      await interceptDialog(electronApp, 1);
      const loaded = page.waitForEvent('domcontentloaded');
      await triggerMenuItem(electronApp, menuLabel);
      await loaded;

      const fileName = workspace.gbFile.split('/').pop();
      if (!fileName) throw new Error('Fixture file name not found.');
      await expect(fileTreeItemByName(page, fileName)).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('edit-mode-bar')).toHaveCount(0);
      expect(readFileSync(workspace.gbFile)).toEqual(savedBytes);
    } finally {
      await restoreDialog(electronApp);
    }
  });
}
